`timescale 1ns/1ps
// NMEA bytes -> UART line (fast baud) -> uart_rx -> nmea_rmc_parser. Logs parser outputs after each sentence.
module tb_nmea;
    localparam CPB = 16;
    reg clk = 0, rst = 1, line = 1;
    wire [7:0] b; wire bv; wire fix, ls, lw, upd; wire [7:0] ld, od; wire [19:0] lm, om;
    uart_rx #(.CLKS_PER_BIT(CPB)) rx (.clk(clk), .rx(line), .data(b), .valid(bv));
    nmea_rmc_parser #(.TIMEOUT_CLKS(1_000_000)) dut (.clk(clk), .rst(rst), .rx_data(b), .rx_valid(bv), .fix(fix),
        .lat_deg(ld), .lat_min(lm), .lat_south(ls), .lon_deg(od), .lon_min(om), .lon_west(lw), .updated(upd));
    always #5 clk = ~clk;
    reg [8:0] mem [0:8191]; integer i, j, fd, k;
    task send(input [7:0] c); begin
        line <= 0; repeat (CPB) @(posedge clk);
        for (j = 0; j < 8; j = j + 1) begin line <= c[j]; repeat (CPB) @(posedge clk); end
        line <= 1; repeat (CPB * 2) @(posedge clk);
    end endtask
    initial begin
        for (i = 0; i < 8192; i = i + 1) mem[i] = 9'bx;
        $readmemh("sim/build/nmea.hex", mem); fd = $fopen("sim/build/nmea.rtl", "w"); k = 0;
        repeat (5) @(posedge clk); rst <= 0;
        for (i = 0; mem[i] !== 9'bx; i = i + 1) begin
            if (mem[i][8]) begin repeat (20) @(posedge clk); $fdisplay(fd, "%0d %0d %0d %0d %0d %0d %0d %0d", k, fix, ld, lm, ls, od, om, lw); k = k + 1; end
            else send(mem[i][7:0]);
        end
        // timeout: GPS unplugged -> no sentences for longer than TIMEOUT_CLKS -> fix must drop
        $fclose(fd);
        i = 0; k = 0; while (k < 2) begin if (mem[i][8]) k = k + 1; i = i + 1; end         // skip to sentence #2 (valid fix)
        while (!mem[i][8]) begin send(mem[i][7:0]); i = i + 1; end
        repeat (20) @(posedge clk);
        if (fix !== 1) $display("timeout test: FAIL (no fix after good sentence)");
        repeat (1_000_100) @(posedge clk);
        if (fix === 0) $display("timeout test: PASS (fix dropped after silence)"); else $display("timeout test: FAIL");
        $finish;
    end
endmodule
