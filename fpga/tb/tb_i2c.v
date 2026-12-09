`timescale 1ns/1ps
// ADT7420 behavioural I2C slave (addr 0x4B, returns the 16-bit temperature register) + adt7420_reader.
module tb_i2c;
    reg clk = 0, rst = 1;
    wire scl, sda; pullup(scl); pullup(sda);
    wire signed [12:0] temp; wire valid;
    adt7420_reader #(.QUARTER(5), .POLL_CLKS(2000)) dut (.clk(clk), .rst(rst), .scl(scl), .sda(sda), .temp(temp), .valid(valid));
    always #5 clk = ~clk;

    // ---- slave ----
    reg present = 1; reg [15:0] reg_val = 16'h0CC0;   // 25.5 degC
    reg sda_lo = 0; assign sda = sda_lo ? 1'b0 : 1'bz;
    integer bitc; reg [7:0] sh; reg rd, addr_ok, active, ack_phase, sending; integer byte_n; reg [7:0] reg_ptr;
    integer starts = 0, stops = 0;
    always @(negedge sda) if (scl === 1'b1) begin active = 1; bitc = 0; byte_n = 0; ack_phase = 0; sending = 0; sh = 0; starts = starts + 1; end
    always @(posedge sda) if (scl === 1'b1) begin active = 0; sda_lo = 0; stops = stops + 1; end
    always @(posedge scl) if (active) begin
        if (ack_phase) begin
            if (sending && sda !== 1'b0) sending = 0;          // master NACK -> stop sending
        end else if (!sending) begin
            sh = {sh[6:0], sda}; bitc = bitc + 1;
        end else bitc = bitc + 1;
    end
    always @(negedge scl) if (active) begin
        if (ack_phase) begin                                   // end of ACK clock
            ack_phase = 0; sda_lo = 0; bitc = 0;
            if (sending) sda_lo = ~(byte_n == 1 ? reg_val[15] : reg_val[7]);
        end else if (bitc == 8) begin
            if (!sending) begin                                // received a byte
                if (byte_n == 0) begin addr_ok = present && (sh[7:1] == 7'h4B); rd = sh[0]; end
                else reg_ptr = sh;
                sda_lo = addr_ok; ack_phase = 1; byte_n = byte_n + 1;
                if (byte_n == 1 && rd && addr_ok) sending = 1;
            end else begin                                     // sent a byte: release for master ACK
                sda_lo = 0; ack_phase = 1; byte_n = byte_n + 1;
            end
        end else if (sending) sda_lo = ~(byte_n == 1 ? reg_val[15 - bitc] : reg_val[7 - bitc]);
    end

    integer errors = 0;
    task expect(input signed [12:0] t, input v);
        begin
            @(posedge dut.busy); @(negedge dut.busy); #1;
            if (valid !== v || (v && temp !== t)) begin errors = errors + 1; $display("FAIL: got temp=%0d valid=%0d, want %0d/%0d", temp, valid, t, v); end
            else $display("ok: temp=%0d (%0.4f degC) valid=%0d", temp, temp / 16.0, valid);
        end
    endtask
    initial begin
        repeat (3) @(posedge clk); rst <= 0;
        expect(13'sd408, 1);                                  // 25.5 degC
        reg_val = 16'hFD60; expect(-13'sd84, 1);              // -5.25 degC
        reg_val = 16'h2580; expect(13'sd1200, 1);             // 75.0 degC
        present = 0;        expect(13'sd1200, 0);             // sensor does not answer -> valid=0
        present = 1; reg_val = 16'h0E48; expect(13'sd457, 1); // 28.5625 degC
        $display("starts=%0d stops=%0d", starts, stops);
        if (errors == 0) $display("tb_i2c PASS"); else $display("tb_i2c FAIL");
        $finish;
    end
endmodule
