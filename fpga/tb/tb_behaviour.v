`timescale 1ns/1ps
// Feeds sim/build/beh_<set>.hex (loud flag + X Y Z per sample) into behaviour_core and logs each window.
module tb_behaviour;
    reg clk = 0, rst = 1, sv = 0, loud = 0;
    reg signed [7:0] ax = 0, ay = 0, az = 0;
    reg [31:0] mem [0:131071];
    wire [2:0] state; wire wd, wl; wire [13:0] we;
    integer i, fd, widx;
    reg [1023:0] hexf, outf;
    behaviour_core #(.SLEEP_WINDOWS(30)) dut (.clk(clk), .rst(rst), .sample_valid(sv), .ax(ax), .ay(ay), .az(az),
        .loud_pulse(loud), .state(state), .window_done(wd), .window_energy(we), .window_loud(wl));
    always #5 clk = ~clk;
    always @(posedge clk) if (wd) begin $fdisplay(fd, "%0d %0d %0d %0d", widx, we, state, wl); widx = widx + 1; end
    initial begin
        for (i = 0; i < 131072; i = i + 1) mem[i] = 32'hxxxxxxxx;
        if (!$value$plusargs("hex=%s", hexf)) hexf = "sim/build/beh_day.hex";
        if (!$value$plusargs("out=%s", outf)) outf = "sim/build/beh_day.rtl";
        $readmemh(hexf, mem); fd = $fopen(outf, "w"); widx = 0;
        repeat (4) @(posedge clk); rst <= 0;
        for (i = 0; mem[i] !== 32'hxxxxxxxx; i = i + 1) begin
            if (mem[i][24]) begin loud <= 1; @(posedge clk); loud <= 0; end   // sound event just before the sample
            {ax, ay, az} <= mem[i][23:0]; sv <= 1; @(posedge clk); sv <= 0;
            repeat (4) @(posedge clk);
        end
        repeat (10) @(posedge clk); $fclose(fd); $finish;
    end
endmodule
