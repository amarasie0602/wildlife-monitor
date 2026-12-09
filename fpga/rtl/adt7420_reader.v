`timescale 1ns/1ps
// ============================================================================
// adt7420_reader.v - reads the on-board ADT7420 temperature sensor (Nexys A7) over I2C
//
//   every POLL_CLKS: START, 0x96 (addr 0x4B, write), 0x00 (temp register),
//                    repeated START, 0x97 (read), MSB (ACK), LSB (NACK), STOP
//   temp = {MSB,LSB} >> 3  -> signed 13-bit, 1/16 degC per LSB (power-on default mode)
//   valid = 1 when the last read got all ACKs from the sensor.
// SCL/SDA are open-drain: the FPGA only ever pulls them low.
// ============================================================================
module adt7420_reader #(
    parameter integer QUARTER   = 250,            // clk cycles per quarter SCL period (100 MHz -> 100 kHz)
    parameter integer POLL_CLKS = 50_000_000,     // read twice a second
    parameter [6:0]   ADDR      = 7'h4B
)(
    input  wire        clk,
    input  wire        rst,
    inout  wire        scl,
    inout  wire        sda,
    output reg  signed [12:0] temp,               // 1/16 degC
    output reg         valid
);
    reg scl_lo = 1'b0, sda_lo = 1'b0;
    assign scl = scl_lo ? 1'b0 : 1'bz;
    assign sda = sda_lo ? 1'b0 : 1'bz;
    reg s0 = 1, s1 = 1;  always @(posedge clk) begin s0 <= sda; s1 <= s0; end   // synchronise SDA

    localparam [2:0] OP_START = 0, OP_WRITE = 1, OP_RSTART = 2, OP_READ = 3, OP_STOP = 4, OP_DONE = 5;
    reg [2:0]  step;                      // position in the transaction
    reg [2:0]  op;   reg [7:0] wbyte;  reg rd_nack;
    always @* begin
        rd_nack = 1'b0; wbyte = 8'h00;
        case (step)
            3'd0: op = OP_START;
            3'd1: begin op = OP_WRITE; wbyte = {ADDR, 1'b0}; end
            3'd2: begin op = OP_WRITE; wbyte = 8'h00; end
            3'd3: op = OP_RSTART;
            3'd4: begin op = OP_WRITE; wbyte = {ADDR, 1'b1}; end
            3'd5: op = OP_READ;
            3'd6: begin op = OP_READ; rd_nack = 1'b1; end
            default: op = OP_STOP;
        endcase
    end

    reg [31:0] timer;
    reg        busy;
    reg [15:0] qcnt;  reg [1:0] q;  reg [3:0] bitn;
    reg [7:0]  sh;    reg ack_ok;   reg [7:0] msb;

    always @(posedge clk) begin
        if (rst) begin
            scl_lo <= 1'b0; sda_lo <= 1'b0; timer <= 0; busy <= 1'b0; step <= 0;
            qcnt <= 0; q <= 0; bitn <= 0; sh <= 0; ack_ok <= 1'b0; msb <= 0; temp <= 0; valid <= 1'b0;
        end else if (!busy) begin
            if (timer >= POLL_CLKS) begin timer <= 0; busy <= 1'b1; step <= 0; q <= 0; qcnt <= 0; bitn <= 0; ack_ok <= 1'b1; end
            else timer <= timer + 1;
        end else if (qcnt != QUARTER - 1) qcnt <= qcnt + 1'b1;
        else begin
            qcnt <= 0; q <= q + 1'b1;
            case (op)
            OP_START: case (q)                                    // SDA falls while SCL high
                0: begin sda_lo <= 1'b0; scl_lo <= 1'b0; end
                1: sda_lo <= 1'b1;
                2: ;
                3: begin scl_lo <= 1'b1; step <= step + 1'b1; bitn <= 0; sh <= wbyte_next(step + 1'b1); end
            endcase
            OP_RSTART: case (q)                                   // release SDA, raise SCL, then START
                0: begin scl_lo <= 1'b1; sda_lo <= 1'b0; end
                1: scl_lo <= 1'b0;
                2: sda_lo <= 1'b1;
                3: begin scl_lo <= 1'b1; step <= step + 1'b1; bitn <= 0; sh <= wbyte_next(step + 1'b1); end
            endcase
            OP_WRITE: case (q)                                    // 8 data bits then read ACK
                0: begin scl_lo <= 1'b1; sda_lo <= (bitn < 8) ? ~sh[7] : 1'b0; end
                1: scl_lo <= 1'b0;
                2: if (bitn == 8 && s1) ack_ok <= 1'b0;             // NACK from the sensor
                3: begin
                       scl_lo <= 1'b1;
                       if (bitn == 8) begin step <= step + 1'b1; bitn <= 0; sh <= wbyte_next(step + 1'b1); end
                       else begin bitn <= bitn + 1'b1; sh <= {sh[6:0], 1'b0}; end
                   end
            endcase
            OP_READ: case (q)                                     // 8 data bits then send ACK/NACK
                0: begin scl_lo <= 1'b1; sda_lo <= (bitn == 8) ? ~rd_nack : 1'b0; end
                1: scl_lo <= 1'b0;
                2: if (bitn < 8) sh <= {sh[6:0], s1};
                3: begin
                       scl_lo <= 1'b1;
                       if (bitn == 8) begin bitn <= 0; step <= step + 1'b1; if (!rd_nack) msb <= sh; end
                       else bitn <= bitn + 1'b1;
                   end
            endcase
            default: case (q)                                     // STOP: SDA rises while SCL high
                0: begin scl_lo <= 1'b1; sda_lo <= 1'b1; end
                1: scl_lo <= 1'b0;
                2: sda_lo <= 1'b0;
                3: begin
                       busy <= 1'b0; valid <= ack_ok;
                       if (ack_ok) temp <= $signed({msb, sh}) >>> 3;
                   end
            endcase
            endcase
        end
    end

    function [7:0] wbyte_next(input [2:0] s);
        case (s)
            3'd1: wbyte_next = {ADDR, 1'b0};
            3'd2: wbyte_next = 8'h00;
            3'd4: wbyte_next = {ADDR, 1'b1};
            default: wbyte_next = 8'h00;
        endcase
    endfunction
endmodule
