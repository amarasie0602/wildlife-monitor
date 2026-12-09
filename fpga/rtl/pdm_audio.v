`timescale 1ns/1ps
// ============================================================================
// pdm_audio.v - on-board PDM microphone (Nexys A7, ADMP421-type) -> loudness
//
//  mic clock = clk / (2*CLK_HALF)            100 MHz / 40 = 2.5 MHz
//  PCM       = number of 1-bits in DEC bits  (0..DEC, ~19.5 kHz for DEC=128)
//  amplitude = |PCM - running DC baseline|
//  block     = sum of amplitude over BLOCK PCM samples  (256 -> ~13 ms)
//
//  loud_pulse : block level >= LOUD_TH                       (shouting, roaring, fighting)
//  shot_pulse : at least SHOT_MIN near-clipping samples (amplitude >= CLIP_TH) within the last
//               BLOCK samples (a SLIDING window, checked at every sample, so a bang that falls
//               across a block boundary is not split in two) while the background was quiet
//               (< BG_QUIET): a sudden very loud impulse, like a gunshot. A long roar does not
//               trigger it (its peaks stay below clipping, and it raises the background first).
// The background level rises slowly (1/16 per block), falls fast (1/4 per block) and is
// not updated by impulse blocks, so one bang cannot raise it.
// L/R select is tied low; data is sampled at the rising edge of the mic clock
// (as in Digilent's reference design). Set SAMPLE_ON_RISE=0 to use the falling edge.
// ============================================================================
module pdm_audio #(
    parameter integer CLK_HALF       = 20,
    parameter integer DEC            = 128,
    parameter integer BLOCK          = 256,
    parameter [15:0]  LOUD_TH        = 16'd4000,
    parameter [7:0]   CLIP_TH        = 8'd40,         // ~62 % of full scale (64)
    parameter [8:0]   SHOT_MIN       = 9'd12,         // ~0.6 ms of near-clipping audio
    parameter [15:0]  BG_QUIET       = 16'd2000,
    parameter [7:0]   SHOT_HOLDOFF   = 8'd20,         // blocks (~260 ms): one bang + its echo = one event
    parameter [15:0]  BG_INIT        = 16'd800,
    parameter integer SAMPLE_ON_RISE = 1
)(
    input  wire        clk,
    input  wire        rst,
    output reg         mic_clk = 1'b0,
    output wire        mic_lrsel,
    input  wire        mic_data,
    output reg  [15:0] level,            // last block level
    output reg  [15:0] background,
    output reg         block_done,
    output reg         loud_pulse,
    output reg         shot_pulse
);
    assign mic_lrsel = 1'b0;

    reg [7:0]  ccnt = 0;
    reg        d0 = 0, d1 = 0;                       // input synchroniser
    reg [7:0]  ones, nbits;
    reg [7:0]  pcm;  reg pcm_v;
    reg [15:0] base;                                 // DC baseline, 8.8 fixed point
    reg [15:0] bsum; reg [8:0] bcnt;
    reg [BLOCK-1:0] win;                             // near-clipping flags of the last BLOCK samples
    reg [8:0]  wcnt;                                 // number of 1s in win
    reg [15:0] holdoff;                              // samples left in the hold-off after a shot
    reg        shot_in_block;
    wire       clip_now = (amp >= CLIP_TH);
    wire [15:0] pcm_fx = {pcm, 8'd0};
    wire [15:0] diff   = (pcm_fx >= base) ? pcm_fx - base : base - pcm_fx;
    wire [7:0]  amp    = diff[15:8];

    always @(posedge clk) begin
        d0 <= mic_data; d1 <= d0;
        pcm_v <= 1'b0; block_done <= 1'b0; loud_pulse <= 1'b0; shot_pulse <= 1'b0;
        if (rst) begin
            ccnt <= 0; mic_clk <= 1'b0; ones <= 0; nbits <= 0; pcm <= 0;
            base <= (DEC / 2) << 8; bsum <= 0; bcnt <= 0; win <= 0; wcnt <= 0; holdoff <= 0; shot_in_block <= 1'b0;
            level <= 0; background <= BG_INIT;
        end else begin
            // ---- mic clock + bit sampling ----
            if (ccnt == CLK_HALF - 1) begin
                ccnt <= 0; mic_clk <= ~mic_clk;
                if ((SAMPLE_ON_RISE != 0) == !mic_clk) begin          // this edge is the sampling edge
                    if (nbits == DEC - 1) begin
                        pcm <= ones + d1; pcm_v <= 1'b1; ones <= 0; nbits <= 0;
                    end else begin
                        ones <= ones + d1; nbits <= nbits + 1'b1;
                    end
                end
            end else ccnt <= ccnt + 1'b1;

            // ---- DC baseline + block level ----
            if (pcm_v) begin
                base <= (pcm_fx >= base) ? base + ((pcm_fx - base) >> 8) : base - ((base - pcm_fx) >> 8);
                if (bcnt == BLOCK - 1) begin
                    level <= bsum + amp; bsum <= 0; bcnt <= 0; block_done <= 1'b1;
                end else begin
                    bsum <= bsum + amp; bcnt <= bcnt + 1'b1;
                end
                // sliding-window impulse detector (every sample)
                win  <= {win[BLOCK-2:0], clip_now};
                wcnt <= wcnt + clip_now - win[BLOCK-1];
                if (holdoff != 0) holdoff <= holdoff - 1'b1;
                else if (wcnt + clip_now - win[BLOCK-1] >= SHOT_MIN && background < BG_QUIET) begin
                    shot_pulse <= 1'b1; shot_in_block <= 1'b1;
                    holdoff <= SHOT_HOLDOFF * BLOCK;
                end
            end

            // ---- block events (one cycle after level is updated) ----
            if (block_done) begin
                loud_pulse <= (level >= LOUD_TH);
                shot_in_block <= 1'b0;
                if (!shot_in_block && holdoff == 0)          // bangs and their echo do not raise the background
                    background <= (level >= background) ? background + ((level - background) >> 4)   // rise slowly
                                                        : background - ((background - level) >> 2);  // fall fast
            end
        end
    end
endmodule
