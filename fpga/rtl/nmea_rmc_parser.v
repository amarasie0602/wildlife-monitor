`timescale 1ns/1ps
// ============================================================================
// nmea_rmc_parser.v - GPS position from NMEA $xxRMC sentences (any GPS module: u-blox NEO-6M/M8N,
// Digilent Pmod GPS, ...). Feed it the bytes from a 9600-baud uart_rx.
//
//   $GPRMC,hhmmss.ss,A,ddmm.mmmmm,N,dddmm.mmmmm,E,...*CS<CR><LF>
//   field:  1         2 3          4 5           6
//
// Output stays in degrees + minutes so no division is needed in hardware:
//   lat = lat_deg + lat_min/600000   (lat_min = minutes x 10000, i.e. 4 decimals of a minute)
// The sentence is only accepted if its checksum matches. fix = 1 while valid
// fixes keep arriving ('A' status); it drops on a 'V' sentence or after TIMEOUT_CLKS of silence.
// ============================================================================
module nmea_rmc_parser #(
    parameter integer TIMEOUT_CLKS = 300_000_000      // 3 s at 100 MHz
)(
    input  wire        clk,
    input  wire        rst,
    input  wire [7:0]  rx_data,
    input  wire        rx_valid,
    output reg         fix,
    output reg  [7:0]  lat_deg,
    output reg  [19:0] lat_min,                       // minutes x 10000 (0..599999)
    output reg         lat_south,
    output reg  [7:0]  lon_deg,
    output reg  [19:0] lon_min,
    output reg         lon_west,
    output reg         updated                        // 1-clock pulse on every accepted RMC sentence
);
    // sentence state
    reg        in_sent, in_cks;
    reg [3:0]  field;
    reg [4:0]  pos;                                   // character position inside the field
    reg [7:0]  cks;                                   // XOR of chars between $ and *
    reg [7:0]  rx_cks; reg [1:0] ncks;
    reg        type_ok, status_a, status_v;
    reg [7:0]  t_lat_deg, t_lon_deg;
    reg [19:0] t_lat_min, t_lon_min;
    reg        t_s, t_w, lat_ok, lon_ok;
    reg [2:0]  ndig;  reg seen_dot;  reg [2:0] nfrac;
    reg [31:0] silence;

    wire       is_digit = (rx_data >= "0") && (rx_data <= "9");
    wire [3:0] d        = rx_data[3:0];
    wire [3:0] hexv     = (rx_data >= "A") ? rx_data[3:0] + 4'd9 : rx_data[3:0];

    // digit x weight lookup (weights used for minutes: 100000, 10000 . 1000, 100, 10, 1)
    function [19:0] dw(input [3:0] dig, input [2:0] k);
        case (k)
            3'd0: dw = dig * 20'd100000;
            3'd1: dw = dig * 20'd10000;
            3'd2: dw = dig * 20'd1000;
            3'd3: dw = dig * 20'd100;
            3'd4: dw = dig * 20'd10;
            3'd5: dw = dig;
            default: dw = 20'd0;
        endcase
    endfunction

    always @(posedge clk) begin
        updated <= 1'b0;
        if (rst) begin
            in_sent <= 1'b0; in_cks <= 1'b0; fix <= 1'b0; silence <= 0;
            lat_deg <= 0; lat_min <= 0; lat_south <= 0; lon_deg <= 0; lon_min <= 0; lon_west <= 0;
        end else begin
            if (silence >= TIMEOUT_CLKS) fix <= 1'b0; else silence <= silence + 1;

            if (rx_valid) begin
                if (rx_data == "$") begin                                     // start of any sentence
                    in_sent <= 1'b1; in_cks <= 1'b0; field <= 0; pos <= 0; cks <= 0;
                    type_ok <= 1'b0; status_a <= 1'b0; status_v <= 1'b0; lat_ok <= 1'b0; lon_ok <= 1'b0;
                    t_lat_deg <= 0; t_lat_min <= 0; t_lon_deg <= 0; t_lon_min <= 0; t_s <= 0; t_w <= 0;
                    ndig <= 0; seen_dot <= 0; nfrac <= 0;
                end else if (in_cks) begin                                      // two hex checksum digits
                    rx_cks <= {rx_cks[3:0], hexv}; ncks <= ncks + 1'b1;
                    if (ncks == 2'd1) begin
                        in_sent <= 1'b0; in_cks <= 1'b0;
                        if (type_ok && field >= 4'd6 && {rx_cks[3:0], hexv} == cks) begin
                            if (status_a && lat_ok && lon_ok) begin
                                fix <= 1'b1; silence <= 0; updated <= 1'b1;
                                lat_deg <= t_lat_deg; lat_min <= t_lat_min; lat_south <= t_s;
                                lon_deg <= t_lon_deg; lon_min <= t_lon_min; lon_west <= t_w;
                            end else if (status_v) begin
                                fix <= 1'b0; updated <= 1'b1;
                            end
                        end
                    end
                end else if (in_sent) begin
                    if (rx_data == "*") begin in_cks <= 1'b1; ncks <= 0; rx_cks <= 0; end
                    else if (rx_data == 8'h0D || rx_data == 8'h0A) in_sent <= 1'b0;   // no checksum -> ignore
                    else begin
                        cks <= cks ^ rx_data;
                        if (rx_data == ",") begin
                            if (field == 4'd3) lat_ok <= (ndig == 3'd4) && seen_dot && (nfrac != 0);
                            if (field == 4'd5) lon_ok <= (ndig == 3'd5) && seen_dot && (nfrac != 0);
                            if (field == 4'd0) type_ok <= (pos == 5'd5) && type_ok;
                            field <= field + 1'b1; pos <= 0; ndig <= 0; seen_dot <= 0; nfrac <= 0;
                        end else begin
                            pos <= pos + 1'b1;
                            case (field)
                            4'd0: case (pos)                                    // "GPRMC" / "GNRMC" / "GLRMC"
                                    5'd0: type_ok <= (rx_data == "G");
                                    5'd2: type_ok <= type_ok && (rx_data == "R");
                                    5'd3: type_ok <= type_ok && (rx_data == "M");
                                    5'd4: type_ok <= type_ok && (rx_data == "C");
                                    default: ;
                                  endcase
                            4'd2: begin status_a <= (rx_data == "A"); status_v <= (rx_data == "V"); end
                            4'd3: if (rx_data == ".") seen_dot <= 1'b1;            // latitude ddmm.mmmm
                                  else if (is_digit && !seen_dot) begin
                                      ndig <= ndig + 1'b1;
                                      if (ndig < 2) t_lat_deg <= t_lat_deg * 8'd10 + d;
                                      else          t_lat_min <= t_lat_min + dw(d, ndig - 3'd2);
                                  end else if (is_digit && nfrac < 4) begin
                                      nfrac <= nfrac + 1'b1; t_lat_min <= t_lat_min + dw(d, nfrac + 3'd2);
                                  end
                            4'd4: t_s <= (rx_data == "S");
                            4'd5: if (rx_data == ".") seen_dot <= 1'b1;            // longitude dddmm.mmmm
                                  else if (is_digit && !seen_dot) begin
                                      ndig <= ndig + 1'b1;
                                      if (ndig < 3) t_lon_deg <= t_lon_deg * 8'd10 + d;
                                      else          t_lon_min <= t_lon_min + dw(d, ndig - 3'd3);
                                  end else if (is_digit && nfrac < 4) begin
                                      nfrac <= nfrac + 1'b1; t_lon_min <= t_lon_min + dw(d, nfrac + 3'd2);
                                  end
                            4'd6: t_w <= (rx_data == "W");
                            default: ;
                            endcase
                        end
                    end
                end
            end
        end
    end
endmodule
