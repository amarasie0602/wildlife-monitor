`timescale 1ns/1ps
// 8N1 UART receiver. CLKS_PER_BIT = clk_freq / baud (e.g. 12e6/115200 = 104)
module uart_rx #(parameter integer CLKS_PER_BIT = 104)(
    input  wire       clk,
    input  wire       rx,
    output reg  [7:0] data,
    output reg        valid      // 1-clock strobe
);
    localparam [1:0] IDLE=0, START=1, DATA=2, STOP=3;
    reg [1:0]  st = IDLE;
    reg [15:0] cnt = 0;
    reg [2:0]  bit_i = 0;
    reg        rx_s0 = 1'b1, rx_s = 1'b1;   // 2-FF synchroniser
    always @(posedge clk) begin
        rx_s0 <= rx; rx_s <= rx_s0;
        valid <= 1'b0;
        case (st)
        IDLE:  if (!rx_s) begin st <= START; cnt <= 0; end
        START: if (cnt == (CLKS_PER_BIT-1)/2) begin
                   if (!rx_s) begin st <= DATA; cnt <= 0; bit_i <= 0; end
                   else st <= IDLE;
               end else cnt <= cnt + 1'b1;
        DATA:  if (cnt == CLKS_PER_BIT-1) begin
                   cnt <= 0;
                   data[bit_i] <= rx_s;
                   if (bit_i == 3'd7) st <= STOP; else bit_i <= bit_i + 1'b1;
               end else cnt <= cnt + 1'b1;
        STOP:  if (cnt == CLKS_PER_BIT-1) begin
                   st <= IDLE; valid <= 1'b1;
               end else cnt <= cnt + 1'b1;
        endcase
    end
endmodule
