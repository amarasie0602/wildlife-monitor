`timescale 1ns/1ps
// End-to-end: fake ADXL362 + fake PDM mic + fake ADT7420 + fake GPS -> collar_top -> UART frames (sim/build/collar_bytes.txt)
//   phase A (samples 0..NA-1) : 'day' motion, quiet mic, GPS sends a fix after ~1/3      -> states must match the model
//   phase B (after NA)        : fight-level motion + loud roaring mic                       -> FIGHT + distress flag
//   phase C (after NB)        : still + one bang                                            -> gunshot flag
module tb_collar;
    reg clk = 0, rst_n = 0;
    always #5 clk = ~clk;
    wire sclk, cs_n, mosi, mclk, lrsel, utx; reg miso = 0; reg mdata = 0; reg gps = 1'b1;
    wire scl, sda; pullup(scl); pullup(sda);
    wire [15:0] led; wire r, g, b;
    collar_top #(.SLEEP_WINDOWS(30), .SAMPLE_CLKS(2000), .ACL_DIV(4), .ACL_START(100), .UART_CPB(8), .GPS_CPB(16),
                 .MIC_HALF(2), .MIC_DEC(128), .MIC_BLOCK(16), .TMP_QUARTER(5), .TMP_POLL(5000), .GPS_TIMEOUT(100_000_000),
                 .DISTRESS_BLOCKS(2), .MIC_LOUD_TH(250), .MIC_SHOT_MIN(3), .MIC_BG_QUIET(125), .MIC_BG_INIT(50)) dut (
        .CLK100MHZ(clk), .CPU_RESETN(rst_n), .ACL_SCLK(sclk), .ACL_CSN(cs_n), .ACL_MOSI(mosi), .ACL_MISO(miso),
        .M_CLK(mclk), .M_LRSEL(lrsel), .M_DATA(mdata), .TMP_SCL(scl), .TMP_SDA(sda), .GPS_TXD(gps),
        .UART_RXD_OUT(utx), .LED(led), .LED16_R(r), .LED16_G(g), .LED16_B(b));

    // ---- ADXL362 fake (SPI mode 0) serving sim/build/collar_acc.hex ----
    reg [23:0] mem [0:65535]; integer idx = 0;
    reg [7:0] cmd, addr, val; integer rbits; reg measure = 0; reg [23:0] cur;
    always @(negedge cs_n) begin rbits = 0; cmd = 0; addr = 0; val = 0; end
    always @(posedge sclk) if (!cs_n) begin
        if (rbits < 8) cmd = {cmd[6:0], mosi};
        else if (rbits < 16) begin addr = {addr[6:0], mosi}; if (rbits == 15) cur = (mem[idx] === 24'hxxxxxx) ? 24'h000040 : mem[idx]; end
        else if (cmd == 8'h0A && addr == 8'h2D) val = {val[6:0], mosi};
        rbits = rbits + 1;
        if (cmd == 8'h0A && addr == 8'h2D && rbits == 24 && val == 8'h02) measure = 1;
    end
    always @(negedge sclk) if (!cs_n && cmd == 8'h0B && addr == 8'h08 && rbits >= 16 && rbits < 40) miso <= measure ? cur[23 - (rbits - 16)] : 1'b0;
    always @(posedge cs_n) if (cmd == 8'h0B && rbits == 40 && measure) idx = idx + 1;

    // ---- PDM mic fake ----
    integer NA, NB; real integ = 0.0, x, amp = 0.02; integer n = 0, seed = 3; reg bang = 0; integer bang_n = 0;
    always @(posedge mclk) begin
        x = amp * $sin(2.0 * 3.14159265 * n / (128.0 * 20.0)) + 0.01 * ($random(seed) % 100) / 100.0;
        if (bang) x = ($sin(2.0 * 3.14159265 * n / (128.0 * 20.0)) >= 0.0) ? 0.95 : -0.95;     // clipped bang
        if (x > 0.99) x = 0.99; if (x < -0.99) x = -0.99;
        mdata = (integ >= 0.0); integ = integ + x - (mdata ? 1.0 : -1.0); n = n + 1;
        if (bang) begin bang_n = bang_n + 1; if (bang_n > 128 * 16) bang = 0; end   // test blocks are 16x shorter
    end

    // ---- ADT7420 fake (same as tb_i2c) ----
    reg [15:0] reg_val = 16'h0CC0;   // 25.5 degC
    reg sda_lo = 0; assign sda = sda_lo ? 1'b0 : 1'bz;
    integer bitc, byte_n; reg [7:0] sh; reg rd, addr_ok, active = 0, ack_phase, sending;
    always @(negedge sda) if (scl === 1'b1) begin active = 1; bitc = 0; byte_n = 0; ack_phase = 0; sending = 0; sh = 0; end
    always @(posedge sda) if (scl === 1'b1) begin active = 0; sda_lo = 0; end
    always @(posedge scl) if (active) begin
        if (ack_phase) begin if (sending && sda !== 1'b0) sending = 0; end
        else if (!sending) begin sh = {sh[6:0], sda}; bitc = bitc + 1; end else bitc = bitc + 1;
    end
    always @(negedge scl) if (active) begin
        if (ack_phase) begin ack_phase = 0; sda_lo = 0; bitc = 0; if (sending) sda_lo = ~(byte_n == 1 ? reg_val[15] : reg_val[7]); end
        else if (bitc == 8) begin
            if (!sending) begin
                if (byte_n == 0) begin addr_ok = (sh[7:1] == 7'h4B); rd = sh[0]; end
                sda_lo = addr_ok; ack_phase = 1; byte_n = byte_n + 1;
                if (byte_n == 1 && rd && addr_ok) sending = 1;
            end else begin sda_lo = 0; ack_phase = 1; byte_n = byte_n + 1; end
        end else if (sending) sda_lo = ~(byte_n == 1 ? reg_val[15 - bitc] : reg_val[7 - bitc]);
    end

    // ---- GPS fake: sends the bytes of sim/build/gps.hex once, at 1/3 of phase A ----
    reg [7:0] gmem [0:255]; integer gi, gj;
    task gsend(input [7:0] c); begin
        gps <= 0; repeat (16) @(posedge clk);
        for (gj = 0; gj < 8; gj = gj + 1) begin gps <= c[gj]; repeat (16) @(posedge clk); end
        gps <= 1; repeat (32) @(posedge clk);
    end endtask

    // ---- capture UART bytes ----
    wire [7:0] cap; wire cap_v; integer fd, nb = 0, fdm;
    uart_rx #(.CLKS_PER_BIT(8)) mon (.clk(clk), .rx(utx), .data(cap), .valid(cap_v));
    always @(posedge clk) if (cap_v) begin $fdisplay(fd, "%0d %0d", nb, cap); nb = nb + 1; end
    // mark which phase each frame belongs to (sample index when the frame starts)
    always @(posedge clk) if (cap_v && cap == 8'hA6) $fdisplay(fdm, "%0d %0d", nb - 1, idx);

    initial begin
        for (idx = 0; idx < 65536; idx = idx + 1) mem[idx] = 24'hxxxxxx;
        $readmemh("sim/build/collar_acc.hex", mem);
        for (gi = 0; gi < 256; gi = gi + 1) gmem[gi] = 8'h00;
        $readmemh("sim/build/gps.hex", gmem);
        if (!$value$plusargs("NA=%d", NA)) NA = 1000; if (!$value$plusargs("NB=%d", NB)) NB = 1200;
        idx = 0; fd = $fopen("sim/build/collar_bytes.txt", "w"); fdm = $fopen("sim/build/collar_marks.txt", "w");
        repeat (10) @(posedge clk); rst_n <= 1;
        wait (idx >= NA / 3);
        for (gi = 0; gmem[gi] != 0; gi = gi + 1) gsend(gmem[gi]);
        wait (idx >= NA); amp = 0.5;                     // phase B: roaring
        wait (idx >= NB); amp = 0.02;                    // phase C: quiet ...
        wait (idx >= NB + 40); bang = 1; bang_n = 0;     // ... then one bang
        while (mem[idx] !== 24'hxxxxxx) @(posedge clk);
        repeat (40000) @(posedge clk);
        $fclose(fd); $fclose(fdm); $display("tb_collar done: %0d samples, %0d bytes", idx, nb); $finish;
    end
endmodule
