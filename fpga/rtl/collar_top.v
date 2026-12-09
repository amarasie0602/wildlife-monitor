`timescale 1ns/1ps
// ============================================================================
// collar_top.v - Wildlife collar on the Digilent Nexys A7-100T
//
//  on-board ADXL362 accelerometer -> behaviour_core  (rest / walk / sleep / run / fight)
//  on-board PDM microphone        -> pdm_audio       (sound level, loud call, gunshot)
//  on-board ADT7420 temperature   -> adt7420_reader
//  external GPS on Pmod JA        -> uart_rx 9600 + nmea_rmc_parser (works without it: "no fix")
//  -> frame_tx: one 17-byte frame every 1.6 s over the micro-USB UART (115200 8N1),
//     copied to Pmod JA pin 7 for a WiFi module (ESP32), so USB and WiFi work at the same time
//
//  LEDs: LD0 rest  LD1 walk  LD2 sleep  LD3 run  LD4 fight
//        LD8 loud sound   LD9 gunshot (held 3 s)   LD13 temp sensor ok
//        LD14 GPS data arriving   LD15 GPS fix
//  RGB LED16: red = fight/gunshot, green = GPS fix, blue flash = frame sent
// ============================================================================
module collar_top #(
    parameter [7:0]   COLLAR_ID     = 8'd1,
    parameter integer CLK_HZ        = 100_000_000,
    parameter integer SLEEP_WINDOWS = 375,
    parameter integer SAMPLE_CLKS   = 10_000_000,       // accelerometer 10 Hz
    parameter integer ACL_DIV       = 50,
    parameter integer ACL_START     = 2_000_000,
    parameter integer UART_CPB      = 868,              // 115200 baud
    parameter integer GPS_CPB       = 10417,            // 9600 baud
    parameter integer MIC_HALF      = 20,
    parameter integer MIC_DEC       = 128,
    parameter integer MIC_BLOCK     = 256,
    parameter integer TMP_QUARTER   = 250,
    parameter integer TMP_POLL      = 50_000_000,
    parameter integer GPS_TIMEOUT   = 300_000_000,
    parameter integer DISTRESS_BLOCKS = 30,             // loud blocks in one window (~0.4 s) = distress call
    parameter [15:0]  MIC_LOUD_TH   = 16'd4000,
    parameter [8:0]   MIC_SHOT_MIN  = 9'd12,
    parameter [15:0]  MIC_BG_QUIET  = 16'd2000,
    parameter [15:0]  MIC_BG_INIT   = 16'd800
)(
    input  wire        CLK100MHZ,
    input  wire        CPU_RESETN,
    // accelerometer
    output wire        ACL_SCLK, ACL_CSN, ACL_MOSI,
    input  wire        ACL_MISO,
    // microphone
    output wire        M_CLK, M_LRSEL,
    input  wire        M_DATA,
    // temperature sensor
    inout  wire        TMP_SCL, TMP_SDA,
    // GPS module TX -> Pmod JA pin 3
    input  wire        GPS_TXD,
    // USB-UART to the PC
    output wire        UART_RXD_OUT,
    // same frames for a WiFi module (ESP32 RX) -> Pmod JA pin 7
    output wire        ESP_TXD,
    output wire [15:0] LED,
    output wire        LED16_R, LED16_G, LED16_B
);
    wire clk = CLK100MHZ;
    reg [1:0] rs = 2'b00;
    always @(posedge clk) rs <= {rs[0], CPU_RESETN};
    wire rst = ~rs[1];

    // ---------------- sensors ----------------
    wire signed [7:0] x, y, z; wire sv;
    adxl362_reader #(.CLK_DIV(ACL_DIV), .SAMPLE_CLKS(SAMPLE_CLKS), .START_DELAY(ACL_START)) u_acl (
        .clk(clk), .rst(rst), .sclk(ACL_SCLK), .cs_n(ACL_CSN), .mosi(ACL_MOSI), .miso(ACL_MISO),
        .x(x), .y(y), .z(z), .sample_valid(sv));

    wire [15:0] lvl, bg; wire blk, loud, shot;
    pdm_audio #(.CLK_HALF(MIC_HALF), .DEC(MIC_DEC), .BLOCK(MIC_BLOCK),
                .LOUD_TH(MIC_LOUD_TH), .SHOT_MIN(MIC_SHOT_MIN), .BG_QUIET(MIC_BG_QUIET), .BG_INIT(MIC_BG_INIT)) u_mic (
        .clk(clk), .rst(rst), .mic_clk(M_CLK), .mic_lrsel(M_LRSEL), .mic_data(M_DATA),
        .level(lvl), .background(bg), .block_done(blk), .loud_pulse(loud), .shot_pulse(shot));

    wire signed [12:0] t16; wire t_ok;
    adt7420_reader #(.QUARTER(TMP_QUARTER), .POLL_CLKS(TMP_POLL)) u_tmp (
        .clk(clk), .rst(rst), .scl(TMP_SCL), .sda(TMP_SDA), .temp(t16), .valid(t_ok));

    wire [7:0] g_byte; wire g_v;
    uart_rx #(.CLKS_PER_BIT(GPS_CPB)) u_gps_rx (.clk(clk), .rx(GPS_TXD), .data(g_byte), .valid(g_v));
    wire fix, lat_s, lon_w, gps_upd; wire [7:0] lat_d, lon_d; wire [19:0] lat_m, lon_m;
    nmea_rmc_parser #(.TIMEOUT_CLKS(GPS_TIMEOUT)) u_nmea (
        .clk(clk), .rst(rst), .rx_data(g_byte), .rx_valid(g_v), .fix(fix),
        .lat_deg(lat_d), .lat_min(lat_m), .lat_south(lat_s), .lon_deg(lon_d), .lon_min(lon_m), .lon_west(lon_w),
        .updated(gps_upd));

    // ---------------- behaviour ----------------
    wire [2:0] state; wire wd; wire [13:0] energy; wire wloud;
    behaviour_core #(.SLEEP_WINDOWS(SLEEP_WINDOWS)) u_beh (
        .clk(clk), .rst(rst), .sample_valid(sv), .ax(x), .ay(y), .az(z), .loud_pulse(loud),
        .state(state), .window_done(wd), .window_energy(energy), .window_loud(wloud));

    // ---------------- per-window sound summary ----------------
    reg [15:0] peak;  reg shot_seen;  reg [7:0] loud_blocks;
    reg [7:0]  snd_byte, flags;  reg send;
    always @(posedge clk) begin
        send <= 1'b0;
        if (rst) begin peak <= 0; shot_seen <= 0; loud_blocks <= 0; snd_byte <= 0; flags <= 0; end
        else if (wd) begin
            snd_byte <= (peak[15:7] > 9'd255) ? 8'd255 : peak[14:7];
            flags    <= {2'b00, t_ok, lon_w, lat_s, fix, (loud_blocks >= DISTRESS_BLOCKS), shot_seen};
            send     <= 1'b1;
            peak <= 0; shot_seen <= 1'b0; loud_blocks <= 0;
        end else begin
            if (blk && lvl > peak) peak <= lvl;
            if (shot) shot_seen <= 1'b1;
            if (loud && loud_blocks != 8'hFF) loud_blocks <= loud_blocks + 1'b1;
        end
    end
    // temperature code (degC - 10) * 4 = t16/4 - 40, clamped
    wire signed [13:0] tq = (t16 >>> 2) - 14'sd40;
    wire [7:0] temp_code = !t_ok ? 8'd0 : (tq < 0) ? 8'd0 : (tq > 255) ? 8'd255 : tq[7:0];

    reg [2:0] st_d; reg [13:0] en_d;  reg send_d;
    always @(posedge clk) begin st_d <= state; en_d <= energy; send_d <= send; end

    wire sending;
    frame_tx #(.CLKS_PER_BIT(UART_CPB)) u_frame (
        .clk(clk), .rst(rst), .send(send_d), .collar_id(COLLAR_ID), .state(st_d), .energy(en_d),
        .sound(snd_byte), .temp_code(temp_code), .flags(flags),
        .lat_deg(lat_d), .lat_min(lat_m), .lon_deg(lon_d), .lon_min(lon_m),
        .tx(UART_RXD_OUT), .sending(sending));
    assign ESP_TXD = UART_RXD_OUT;                      // WiFi bridge gets an identical copy

    // ---------------- LEDs ----------------
    function [26:0] stretch(input [26:0] c, input trig);  stretch = trig ? 27'd1 : (c != 0 ? c + 1'b1 : 0);  endfunction
    reg [26:0] c_loud = 0, c_gps = 0, c_tx = 0;          // ~1.3 s at 100 MHz (2^27 cycles)
    reg [28:0] c_shot = 0;                               // ~3-5 s
    always @(posedge clk) begin
        c_loud <= stretch(c_loud, loud);
        c_gps  <= stretch(c_gps, g_v);
        c_tx   <= (send_d) ? 27'd1 : (c_tx != 0 && c_tx < 27'd10_000_000 ? c_tx + 1'b1 : 0);   // 0.1 s flash
        c_shot <= shot ? 29'd1 : (c_shot != 0 && c_shot < 29'd300_000_000 ? c_shot + 1'b1 : 0);
    end
    assign LED[4:0]  = {state == 3'd4, state == 3'd3, state == 3'd2, state == 3'd1, state == 3'd0};
    assign LED[7:5]  = 3'b000;
    assign LED[8]    = c_loud != 0;
    assign LED[9]    = c_shot != 0;
    assign LED[12:10]= 3'b000;
    assign LED[13]   = t_ok;
    assign LED[14]   = c_gps != 0;
    assign LED[15]   = fix;
    assign LED16_R   = (state == 3'd4) || (c_shot != 0);
    assign LED16_G   = fix;
    assign LED16_B   = c_tx != 0;
endmodule
