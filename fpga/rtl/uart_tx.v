`timescale 1ns/1ps
// 8N1 UART transmitter.
module uart_tx #(parameter integer CLKS_PER_BIT = 104)(
    input  wire       clk,
    input  wire       start,     // 1-clock strobe (ignored while busy)
    input  wire [7:0] data,
    output reg        tx = 1'b1,
    output wire       busy
);
    reg [9:0]  shifter = 10'h3FF;
    reg [3:0]  nbits = 0;
    reg [15:0] cnt = 0;
    assign busy = (nbits != 0);
    always @(posedge clk) begin
        if (!busy) begin
            if (start) begin
                shifter <= {1'b1, data, 1'b0};  // stop, data(LSB first), start
                nbits <= 4'd10; cnt <= 0;
            end
        end else if (cnt == CLKS_PER_BIT-1) begin
            cnt <= 0;
            tx <= shifter[0];
            shifter <= {1'b1, shifter[9:1]};
            nbits <= nbits - 1'b1;
        end else cnt <= cnt + 1'b1;
        if (!busy && !start) tx <= 1'b1;
    end
endmodule
