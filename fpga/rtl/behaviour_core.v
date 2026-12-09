`timescale 1ns/1ps
// ============================================================================
// behaviour_core.v - animal behaviour classifier for the wildlife collar
//
// Input : one 3-axis accelerometer sample (signed 8 bit/axis) per sample_valid pulse,
//         plus loud_pulse from the microphone block (any loud sound block).
// Output: behaviour state once per window of 16 samples (1.6 s at 10 Hz):
//           0 REST | 1 WALK | 2 SLEEP | 3 RUN | 4 FIGHT
//
//  1. diff   = |dx|+|dy|+|dz| vs the previous sample (gravity cancels out)
//  2. window energy e = sum of diff over 16 samples
//  3. class  e < T_STILL -> still, < T_WALK -> rest, < T_RUN -> walk, else run
//  4. FIGHT  = run-level motion AND a loud sound in the same window (immediate)
//  5. SLEEP  = still for SLEEP_WINDOWS windows in a row
//  6. REST/WALK/RUN change only after the same class is seen in 2 windows in a row
//     (debounce, so one bump does not flip the state)
// The window-end logic is a 3-stage pipeline so it meets timing at 100 MHz.
// ============================================================================
module behaviour_core #(
    parameter [13:0] T_STILL       = 14'd60,
    parameter [13:0] T_WALK        = 14'd250,
    parameter [13:0] T_RUN         = 14'd1200,
    parameter integer SLEEP_WINDOWS= 375          // 375 x 1.6 s = 10 min
)(
    input  wire              clk,
    input  wire              rst,
    input  wire              sample_valid,
    input  wire signed [7:0] ax, ay, az,
    input  wire              loud_pulse,          // from pdm_audio, any time during the window
    output reg  [2:0]        state,
    output reg               window_done,
    output reg  [13:0]       window_energy,
    output reg               window_loud          // a loud sound happened in this window
);
    localparam [2:0] S_REST = 3'd0, S_WALK = 3'd1, S_SLEEP = 3'd2, S_RUN = 3'd3, S_FIGHT = 3'd4;

    reg signed [7:0] px, py, pz;
    reg              have_prev;
    reg [13:0]       acc;
    reg [3:0]        cnt;
    reg              loud_acc;                    // loud sound seen since last window end

    wire signed [8:0] dx = ax - px;
    wire signed [8:0] dy = ay - py;
    wire signed [8:0] dz = az - pz;
    wire [7:0] adx = dx[8] ? -dx[7:0] : dx[7:0];
    wire [7:0] ady = dy[8] ? -dy[7:0] : dy[7:0];
    wire [7:0] adz = dz[8] ? -dz[7:0] : dz[7:0];
    wire [13:0] acc_next = acc + (have_prev ? ({6'b0, adx} + {6'b0, ady} + {6'b0, adz}) : 14'd0);

    // pipeline registers
    reg        p1, p2;
    reg [13:0] e1, e2;
    reg        loud1, fight2, sleep2;
    reg [2:0]  cand2, last_cand;
    reg [15:0] still_cnt;

    // stage-2 combinational
    wire is_still = (e1 < T_STILL);
    wire [2:0] cand = (e1 < T_WALK) ? S_REST : (e1 < T_RUN) ? S_WALK : S_RUN;
    wire [15:0] still_n = is_still ? ((still_cnt == 16'hFFFF) ? still_cnt : still_cnt + 1'b1) : 16'd0;

    always @(posedge clk) begin
        window_done <= 1'b0;
        if (rst) begin
            px <= 0; py <= 0; pz <= 0; have_prev <= 1'b0; acc <= 0; cnt <= 0; loud_acc <= 1'b0;
            p1 <= 1'b0; p2 <= 1'b0; e1 <= 0; e2 <= 0; loud1 <= 1'b0; fight2 <= 1'b0; sleep2 <= 1'b0;
            cand2 <= S_REST; last_cand <= S_REST; still_cnt <= 0;
            state <= S_REST; window_energy <= 0; window_loud <= 1'b0;
        end else begin
            p1 <= 1'b0; p2 <= 1'b0;

            // ---- stage 1: accumulate samples, close the window ----
            if (sample_valid) begin
                px <= ax; py <= ay; pz <= az; have_prev <= 1'b1;
                if (cnt == 4'd15) begin
                    cnt <= 0; acc <= 0;
                    e1 <= acc_next; loud1 <= loud_acc | loud_pulse; loud_acc <= 1'b0; p1 <= 1'b1;
                end else begin
                    cnt <= cnt + 1'b1; acc <= acc_next;
                    if (loud_pulse) loud_acc <= 1'b1;
                end
            end else if (loud_pulse) loud_acc <= 1'b1;

            // ---- stage 2: classify ----
            if (p1) begin
                e2 <= e1; cand2 <= cand; still_cnt <= still_n;
                sleep2 <= (still_n >= SLEEP_WINDOWS);
                fight2 <= (e1 >= T_RUN) && loud1;
                window_loud <= loud1;
                p2 <= 1'b1;
            end

            // ---- stage 3: state decision ----
            if (p2) begin
                window_done <= 1'b1; window_energy <= e2; last_cand <= cand2;
                if (fight2)                 state <= S_FIGHT;
                else if (sleep2)            state <= S_SLEEP;
                else if (cand2 == last_cand) state <= cand2;
                // else: keep the previous state for one more window (debounce)
            end
        end
    end
endmodule
