`timescale 1ns/1ps
// ============================================================================
// frame_tx.v - sends one 17-byte telemetry frame per behaviour window over the UART
//
//  byte 0     0xA6                      frame start
//  byte 1     collar id
//  byte 2     state  (0 rest, 1 walk, 2 sleep, 3 run, 4 fight)
//  byte 3-4   motion energy (big endian)
//  byte 5     sound level 0-255
//  byte 6     temperature code  (degC - 10) x 4, clamped 0-255
//  byte 7     flags: b0 gunshot  b1 distress call  b2 GPS fix  b3 south  b4 west  b5 temp valid
//  byte 8     latitude degrees     byte 9-11  latitude minutes x 10000 (24 bit, big endian)
//  byte 12    longitude degrees    byte 13-15 longitude minutes x 10000
//  byte 16    checksum = XOR of bytes 1..15
// ============================================================================
module frame_tx #(
    parameter integer CLKS_PER_BIT = 868                 // 100 MHz / 115200
)(
    input  wire        clk,
    input  wire        rst,
    input  wire        send,                             // 1-clock pulse: latch inputs and send
    input  wire [7:0]  collar_id,
    input  wire [2:0]  state,
    input  wire [13:0] energy,
    input  wire [7:0]  sound,
    input  wire [7:0]  temp_code,
    input  wire [7:0]  flags,
    input  wire [7:0]  lat_deg,
    input  wire [19:0] lat_min,
    input  wire [7:0]  lon_deg,
    input  wire [19:0] lon_min,
    output wire        tx,
    output reg         sending
);
    reg [127:0] payload;                                 // bytes 1..15 (byte 1 in the top bits) + spare
    reg [4:0]   idx;
    reg [1:0]   phase;
    reg [7:0]   chk;
    reg [7:0]   tx_data;  reg tx_start;
    wire        busy;

    uart_tx #(.CLKS_PER_BIT(CLKS_PER_BIT)) u_tx (.clk(clk), .start(tx_start), .data(tx_data), .tx(tx), .busy(busy));

    wire [7:0] cur = (idx == 0) ? 8'hA6 : (idx == 16) ? chk : payload[127 - (idx - 1) * 8 -: 8];

    always @(posedge clk) begin
        tx_start <= 1'b0;
        if (rst) begin
            sending <= 1'b0; idx <= 0; phase <= 0; chk <= 0; payload <= 0; tx_data <= 0;
        end else if (!sending) begin
            if (send) begin
                payload <= {collar_id, 5'd0, state, 2'b00, energy, sound, temp_code, flags,
                            lat_deg, 4'd0, lat_min, lon_deg, 4'd0, lon_min, 8'd0};
                sending <= 1'b1; idx <= 0; phase <= 0; chk <= 0;
            end
        end else case (phase)
            2'd0: if (!busy) begin
                      tx_data <= cur; tx_start <= 1'b1; phase <= 2'd1;
                      if (idx >= 1 && idx <= 15) chk <= chk ^ cur;
                  end
            2'd1: phase <= 2'd2;                         // uart_tx raises busy on this edge
            default: if (!busy) begin
                      phase <= 2'd0;
                      if (idx == 5'd16) sending <= 1'b0; else idx <= idx + 1'b1;
                  end
        endcase
    end
endmodule
