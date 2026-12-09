`timescale 1ns/1ps
// ============================================================================
// adxl362_reader.v - reads the on-board ADXL362 3-axis accelerometer (Nexys A7)
// over SPI mode 0, and produces one (x,y,z) 8-bit sample every SAMPLE_CLKS.
//   init : write 0x02 to POWER_CTL (reg 0x2D)  -> measurement mode (+-2 g)
//   loop : READ cmd 0x0B, addr 0x08 (XDATA) -> X,Y,Z 8-bit, 1 g ~ 62 counts
// ============================================================================
module adxl362_reader #(
    parameter integer CLK_DIV      = 50,          // clk cycles per SCLK half period (100 MHz/100 = 1 MHz)
    parameter integer SAMPLE_CLKS  = 10_000_000,  // 10 Hz at 100 MHz
    parameter integer START_DELAY  = 2_000_000    // ~20 ms power-up wait at 100 MHz
)(
    input  wire       clk,
    input  wire       rst,                 // active high
    output reg        sclk = 1'b0,
    output reg        cs_n = 1'b1,
    output reg        mosi = 1'b0,
    input  wire       miso,
    output reg  signed [7:0] x, y, z,
    output reg        sample_valid
);
    localparam [2:0] S_POWER=0, S_INIT=1, S_WAIT=2, S_READ=3, S_XFER=4, S_END=5;
    reg [2:0]  st;
    reg [31:0] timer;
    reg [15:0] cnt;
    reg [5:0]  bitn, nbits;
    reg [39:0] txs, rxs;
    reg        is_read;

    task start_xfer(input [39:0] data, input [5:0] n, input rd);
        begin
            txs <= {data[38:0], 1'b0}; mosi <= data[39]; nbits <= n; is_read <= rd;
            bitn <= 0; cnt <= 0; sclk <= 1'b0; cs_n <= 1'b0; st <= S_XFER;
        end
    endtask

    always @(posedge clk) begin
        sample_valid <= 1'b0;
        if (rst) begin
            st <= S_POWER; timer <= 0; cnt <= 0; sclk <= 0; cs_n <= 1; mosi <= 0;
            x <= 0; y <= 0; z <= 0; bitn <= 0; nbits <= 0; txs <= 0; rxs <= 0; is_read <= 0;
        end else case (st)
        S_POWER: if (timer >= START_DELAY) begin timer <= 0; st <= S_INIT; end else timer <= timer + 1;
        S_INIT:  start_xfer({8'h0A, 8'h2D, 8'h02, 16'h0000}, 6'd24, 1'b0);
        S_WAIT:  if (timer >= SAMPLE_CLKS) begin timer <= 0; st <= S_READ; end else timer <= timer + 1;
        S_READ:  start_xfer({8'h0B, 8'h08, 24'h000000}, 6'd40, 1'b1);
        S_XFER: begin
            if (cnt == CLK_DIV-1) begin
                cnt <= 0;
                if (!sclk) begin                        // rising edge: slave data valid
                    sclk <= 1'b1; rxs <= {rxs[38:0], miso};
                end else begin                          // falling edge: next MOSI bit
                    sclk <= 1'b0;
                    if (bitn == nbits-1) begin st <= S_END; end
                    else begin bitn <= bitn + 1'b1; mosi <= txs[39]; txs <= {txs[38:0], 1'b0}; end
                end
            end else cnt <= cnt + 1'b1;
        end
        S_END: begin
            if (cnt == CLK_DIV-1) begin
                cnt <= 0; cs_n <= 1'b1; mosi <= 1'b0; st <= S_WAIT; timer <= 0;
                if (is_read) begin x <= rxs[23:16]; y <= rxs[15:8]; z <= rxs[7:0]; sample_valid <= 1'b1; end
            end else cnt <= cnt + 1'b1;
        end
        default: st <= S_POWER;
        endcase
    end
endmodule
