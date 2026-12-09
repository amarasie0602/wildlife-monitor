`timescale 1ns/1ps
// Behavioural PDM microphone (1st-order sigma-delta) driving pdm_audio.
// Script (blocks of 256 PCM samples ~13 ms):
//   0-29 quiet | 30-33 call ramps up | 34-43 loud call (roar) | quiet ...
//   60  : 13 ms bang
//   85  : 2 ms clipped bang inside the block
//   110/111 : 1.2 ms clipped bang ACROSS the block boundary (half in each block)
module tb_pdm;
    reg clk = 0, rst = 1; reg mdata = 0;
    wire mclk, lrsel; wire [15:0] level, bg; wire blk, loud, shot;
    pdm_audio #(.CLK_HALF(2)) dut (.clk(clk), .rst(rst), .mic_clk(mclk), .mic_lrsel(lrsel), .mic_data(mdata),
        .level(level), .background(bg), .block_done(blk), .loud_pulse(loud), .shot_pulse(shot));
    always #5 clk = ~clk;

    real integ = 0.0, x, amp; integer n = 0, pcm, b, blkno = 0, seed = 7;
    function real amp_of(input integer bb);
        if (bb < 30) amp_of = 0.02;
        else if (bb < 34) amp_of = 0.02 + 0.12 * (bb - 29);
        else if (bb < 44) amp_of = 0.5;
        else if (bb == 60) amp_of = 0.9;
        else amp_of = 0.02;
    endfunction
    always @(posedge mclk) begin
        pcm = n / 128; b = pcm / 256;
        amp = amp_of(b);
        x = amp * $sin(2.0 * 3.14159265 * n / (128.0 * 20.0)) + 0.01 * ($random(seed) % 100) / 100.0;
        if ((b == 85 && pcm % 256 >= 100 && pcm % 256 < 140) ||                     // 2 ms bang
            (pcm >= 111 * 256 - 12 && pcm < 111 * 256 + 12))                        // 1.2 ms bang across the boundary
            x = ($sin(2.0 * 3.14159265 * n / (128.0 * 20.0)) >= 0.0) ? 0.95 : -0.95;
        if (x > 0.99) x = 0.99; if (x < -0.99) x = -0.99;
        mdata = (integ >= 0.0);
        integ = integ + x - (mdata ? 1.0 : -1.0);
        n = n + 1;
    end
    integer loud_q = 0, loud_l = 0, shot_q = 0, shot_l = 0, s1 = 0, s2 = 0, s3 = 0, fd;
    always @(posedge clk) begin
        if (blk) blkno = blkno + 1;
        if (blk) $fdisplay(fd, "%0d level=%0d bg=%0d", blkno, level, bg);
        if (loud) begin if (blkno >= 31 && blkno <= 45) loud_l = loud_l + 1; else if (blkno != 61) loud_q = loud_q + 1; end
        if (shot) begin
            if (blkno >= 60 && blkno <= 61) s1 = s1 + 1;
            else if (blkno >= 85 && blkno <= 86) s2 = s2 + 1;
            else if (blkno >= 110 && blkno <= 112) s3 = s3 + 1;
            else if (blkno >= 30 && blkno <= 45) shot_l = shot_l + 1;
            else shot_q = shot_q + 1;
        end
    end
    initial begin
        fd = $fopen("sim/build/pdm_levels.txt", "w");
        repeat (5) @(posedge clk); rst <= 0;
        wait (blkno == 120);
        $fclose(fd);
        $display("loud pulses: during call=%0d  during quiet=%0d", loud_l, loud_q);
        $display("shot pulses: 13 ms bang=%0d  2 ms bang=%0d  1.2 ms bang across blocks=%0d  during call=%0d  during quiet=%0d", s1, s2, s3, shot_l, shot_q);
        if (loud_l >= 8 && loud_q == 0 && s1 == 1 && s2 == 1 && s3 == 1 && shot_l == 0 && shot_q == 0) $display("tb_pdm PASS"); else $display("tb_pdm FAIL");
        $finish;
    end
endmodule
