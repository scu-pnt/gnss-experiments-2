// GPS constants
const SAMPLE_RATE = 2.4e6;
const CHIP_RATE = 1.023e6;
const DATA_RATE = 50;
const PRN_PERIOD = 1023;

// acquisition and tracking options
const NUM_INTEGRATIONS_ACQ = 5;                // # code periods; TODO decouple acq from chunk size
const NUM_INTEGRATIONS_TRACK = 1;               // # code periods
const FREQ_RANGE = 5e3;                         // Hz
const FREQ_STEP = 250;                          // Hz
const PEAK_RATIO_THRESHOLD = 1.2;
const DLL_SPACING = 0.5;                        // chips

let RATE = 20;                                  // steps per second

// generate PRN codes
const generate_codes = () => {

    const codes = {};

    const taps = {
        1: [1,5],   2: [2,6],   3: [3,7],   4: [4,8],
        5: [0,8],   6: [1,9],   7: [0,7],   8: [1,8],
        9: [2,9],   10: [1,2],  11: [2,3],  12: [4,5],
        13: [5,6],  14: [6,7],  15: [7,8],  16: [8,9],
        17: [0,3],  18: [1,4],  19: [2,5],  20: [3,6],
        21: [4,7],  22: [5,8],  23: [0,2],  24: [3,5],
        25: [4,6],  26: [5,7],  27: [6,8],  28: [7,9],
        29: [0,5],  30: [1,6],  31: [2,7],  32:[3,8]
    };

    for(const prn in taps) {

        const [tap1, tap2] = taps[prn];
        
        const g1 = new Array(10).fill(1);
        const g2 = new Array(10).fill(1);

        const code = [];

        for(let i = 0; i < PRN_PERIOD; i++) {

            g1.unshift(g1[2] ^ g1[9]);
            const g1_bit = g1.pop();

            const g2_bit = g2[tap1] ^ g2[tap2];
            g2.unshift(g2[1] ^ g2[2] ^ g2[5] ^ g2[7] ^ g2[8] ^ g2[9]);
            g2.pop();

            code.push(g1_bit ^ g2_bit);

        }

        codes[prn] = code;

    }

    return codes;

};

const codes = generate_codes();

// complex multiplication
const cmul = (I1, Q1, I2, Q2) => [I1*I2-Q1*Q2, I1*Q2 + I2*Q1];

// receiver state
const channels = [];
const CHANNEL_STATE = {
    NOT_FOUND: "not_found",
    SEARCHING: "searching",
    TRACKING: "tracking"
};

let i = 0;
for(const prn in codes) {
    channels.push({
        prn_num: prn,                       
        state: CHANNEL_STATE.NOT_FOUND,
        search_cooldown: prn == 17 || prn == 22 ? 10 : 1e9
    });
    i++;
}

// track how many samples have been processed
let num_samples = 0;

const log_event = str => {
    console.log(str); // TODO make this display somewhere on the webpage
};

const fll_filter = {gain_P: 0.02, gain_I: 0.0014};
const dll_filter = {gain_P: 0.005, gain_I: 0.0000143};
const pll_filter = {gain_P: 0.0084, gain_I: 0.00023};

// handle new I/Q point for channel
const on_iq_point = channel => {

    // compute angle between successive IQ points
    const [I2, Q2] = channel.IQ;
    let samples_angle = null;
    if(channel.IQ_last) {         
        const [I1, Q1] = channel.IQ_last;
        const cross = (I1*Q2 - I2*Q1);
        const dot = I1*I2 + Q1*Q2;
        samples_angle = Math.atan2(cross, dot);
    }

    channel.IQ_last = channel.IQ;

    // try PLL tracking
    if(channel.use_pll) {
        
        const angle = -Math.atan(Q2/I2);
        const int_out = pll_filter.gain_I*angle + channel.pll_int_last;
        channel.pll_int_last = int_out;
        //channel.carrier_freq = pll_filter.gain_P*angle + int_out;

    } else if(samples_angle != null && Math.abs(samples_angle) < Math.PI/2) {

        const discrim = -samples_angle / (NUM_INTEGRATIONS_TRACK * PRN_PERIOD / CHIP_RATE); // convert to a frequency

        const int_out = fll_filter.gain_I*discrim + channel.fll_int_last;
        channel.fll_int_last = int_out;                    
        channel.carrier_freq = fll_filter.gain_P*discrim + int_out;

    }

    // DLL tracking
    const dll_err = (channel.pow_early - channel.pow_late)/(channel.pow_late + channel.pow_early);
    const dll_int_out = dll_filter.gain_I*dll_err + channel.dll_int_last;
    channel.dll_int_last = dll_int_out;
    channel.code_freq = dll_filter.gain_P*dll_err + dll_int_out;

    // --- plots stuff ---
    channel.dom.carrier_freq_plotter.add_data(channel.carrier_freq);
    channel.dom.code_freq_plotter.add_data(channel.code_freq);
    channel.dom.iq_plotter.add_data(...channel.IQ);
    channel.dom.iq_plotter_2d.add_data(channel.IQ);
    channel.dom.phase_plotter.add_data(-Math.atan(Q2/I2));
    channel.dom.dll_err_plotter.add_data(dll_err);

};

const process_samples = ([I,Q]) => {

    for(const channel of channels) {

        if(channel.state == CHANNEL_STATE.TRACKING) {

            if(channel.reset_tracking) {
            
                // accumulator for correlator output
                channel.I_sum = 0;
                channel.Q_sum = 0;
                channel.I_early_sum = 0;
                channel.Q_early_sum = 0;
                channel.I_late_sum = 0;
                channel.Q_late_sum = 0;     
                channel.periods_summed = 0;
                channel.periods_to_sum = NUM_INTEGRATIONS_TRACK;

                // latest and previous IQ points
                channel.IQ = [];
                channel.IQ_last = null;
                  
                // tracking loop variables
                channel.fll_int_last = channel.acq_freq_shift;
                channel.dll_int_last = CHIP_RATE;

                // carrier and code state
                channel.carrier_phase = 0;
                channel.carrier_freq = channel.acq_freq_shift;
                channel.code_phase = channel.acq_code_delay;
                channel.code_freq = CHIP_RATE;

                channel.reset_tracking = false;

            }

            if(channel.launch_pll) {

                if(!channel.carrier_freq_hist) {
                    channel.carrier_freq_hist = [];
                }

                channel.carrier_freq_hist.push(channel.carrier_freq);
                if(channel.carrier_freq_hist.length == 20) {
                    channel.pll_int_last = channel.carrier_freq_hist.reduce((a,c) => a+c, 0) / channel.carrier_freq_hist.length;
                    channel.carrier_freq_hist = [];
                    channel.use_pll = true;
                    channel.launch_pll = false;
                    log_event(`launching PLL for channel ${channel.prn_num} with f = ${channel.pll_int_last} Hz`);
                }

            }

            for(let i = 0; i < I.length; i++) {
                
                // mix 
                const nco_i = Math.cos(channel.carrier_phase);
                const nco_q = Math.sin(channel.carrier_phase);
                [I_mixed, Q_mixed] = cmul(I[i], Q[i], nco_i, nco_q);

                // step carrier phase
                channel.carrier_phase += 2*Math.PI*channel.carrier_freq/SAMPLE_RATE;

                // correlate and accumulate
                const code_value = codes[channel.prn_num][Math.floor(channel.code_phase)] * 2 - 1;
                channel.I_sum += code_value * I_mixed;
                channel.Q_sum += code_value * Q_mixed;
                const code_value_early = codes[channel.prn_num][Math.floor(channel.code_phase + DLL_SPACING) % 1023] * 2 - 1;
                channel.I_early_sum += code_value_early * I_mixed;
                channel.Q_early_sum += code_value_early * Q_mixed;
                const code_value_late  = codes[channel.prn_num][Math.floor(channel.code_phase - DLL_SPACING + 1023) % 1023] * 2 - 1;
                channel.I_late_sum += code_value_late * I_mixed;
                channel.Q_late_sum += code_value_late * Q_mixed;

                // step code phase
                channel.code_phase += channel.code_freq / SAMPLE_RATE;
                if(channel.code_phase >= PRN_PERIOD) {

                    channel.code_phase = channel.code_phase - PRN_PERIOD;

                    // if we crossed a period boundary, decrement the counter for periods to integrate
                    channel.periods_summed++;

                    if(channel.periods_summed == channel.periods_to_sum) {
                        channel.IQ = [channel.I_sum / channel.periods_to_sum, channel.Q_sum / channel.periods_to_sum];
                        channel.pow_early = Math.sqrt((channel.I_early_sum/channel.periods_to_sum)**2 + (channel.Q_early_sum/channel.periods_to_sum)**2);
                        channel.pow_late = Math.sqrt((channel.I_late_sum/channel.periods_to_sum)**2 + (channel.Q_late_sum/channel.periods_to_sum)**2);
                        on_iq_point(channel);
                        channel.I_sum = 0;
                        channel.Q_sum = 0;
                        channel.I_early_sum = 0;
                        channel.Q_early_sum = 0;
                        channel.I_late_sum = 0;
                        channel.Q_late_sum = 0;
                        channel.periods_summed = 0;
                    }

                }

            }

        } else if(channel.state == CHANNEL_STATE.SEARCHING) {

            if(channel.reset_acquisition) {
                channel.correls = [];
                channel.num_integrations = NUM_INTEGRATIONS_ACQ;
                channel.reset_acquisition = false;
            } 

            // search over frequency range
            let f_bin = 0;
            for(let freq_shift = -FREQ_RANGE; freq_shift <= FREQ_RANGE; freq_shift += FREQ_STEP) {
                
                // frequency shift the signal
                const I_freq_shifted = new Float32Array(I.length);
                for(let i = 0; i < I.length; i++) {
                    const t = (i+num_samples)/SAMPLE_RATE;
                    const nco_i = Math.cos(2*Math.PI*freq_shift*t);
                    const nco_q = Math.sin(2*Math.PI*freq_shift*t);
                    [I_shifted, _] = cmul(I[i], Q[i], nco_i, nco_q);
                    I_freq_shifted[i] = I_shifted;
                }

                if(!channel.correls[f_bin]) {
                    channel.correls[f_bin] = new Float32Array(PRN_PERIOD);
                }

                // try each code phase
                for(let code_delay = 0; code_delay < PRN_PERIOD; code_delay++) {

                    let correl_sum = 0;
                    for(let i = 0; i < I.length; i++) {
                        const code_value = codes[channel.prn_num][Math.floor((i+num_samples)/SAMPLE_RATE*CHIP_RATE + code_delay) % PRN_PERIOD]*2-1;
                        correl_sum += code_value * I_freq_shifted[i];
                    }
                    channel.correls[f_bin][code_delay] += Math.abs(correl_sum);

                }

                f_bin++;
            }

            channel.num_integrations--;
            if(channel.num_integrations == 0) {

                // find max peak, and its code delay/frequency
                let max1 = 0;
                let max1_f_bin = null, max1_delay_bin = null;

                for(let f_bin = 0; f_bin < channel.correls.length; f_bin++) {
                    for(let delay = 0; delay < channel.correls[f_bin].length; delay++) {
                        if(channel.correls[f_bin][delay] > max1) {
                            max1 = channel.correls[f_bin][delay];
                            max1_f_bin = f_bin;
                            max1_delay_bin = delay;
                        }
                    }
                }

                // find secondary peak; ignore ones too close to the max peak
                let max2 = 0;
                for(let f_bin = 0; f_bin < channel.correls.length; f_bin++) {
                    for(let delay = 0; delay < channel.correls[f_bin].length; delay++) {
                        if(channel.correls[f_bin][delay] > max2 && Math.abs(delay - max1_delay_bin) > 5) {
                            max2 = channel.correls[f_bin][delay];
                        }
                    }
                }

                channel.peak_ratio = max1/max2;
                channel.peak_f_bin = max1_f_bin;
                channel.peak_delay_bin = max1_delay_bin;

                if(channel.peak_ratio > PEAK_RATIO_THRESHOLD) {
                    log_event(`acquired PRN ${channel.prn_num} at peak ratio ${channel.peak_ratio}`);
                    channel.state = CHANNEL_STATE.TRACKING;
                    channel.reset_tracking = true;
                    channel.acq_freq_shift = -FREQ_RANGE + max1_f_bin*FREQ_STEP;
                    channel.acq_code_delay = max1_delay_bin;
                } else {
                    channel.state = CHANNEL_STATE.NOT_FOUND;
                    channel.search_cooldown = NUM_INTEGRATIONS_ACQ * 40; // if nothing was found, don't search for another while
                }

                channel.dom.correls_plot_stale = true;

            }

        } else if(channel.state == CHANNEL_STATE.NOT_FOUND) {

            // if the cooldown has expired, start searching!
            channel.search_cooldown--;
            if(channel.search_cooldown <= 0) {
                channel.correls = null;
                channel.state = CHANNEL_STATE.SEARCHING;
                channel.reset_acquisition = true;
            }

        }

    }

    // update global sample counter
    num_samples += I.length;

};

const channels_table = document.getElementById("channels-table");
const channel_view = document.getElementById("channel-view");
const channel_template = document.getElementById("channel-template");
const row_template = document.getElementById("channel-entry-template");

let current_channel_display = null;

const init_displays = () => {

    for(const channel of channels) {

        channel.dom = {};

        // make list entry
        const row = row_template.cloneNode(true);
        row.style.display = "";
        channels_table.append(row);

        channel.dom.row_name = row.querySelector(".channel-name");
        channel.dom.row_name.textContent = `PRN ${channel.prn_num}`;
        channel.dom.row_name.addEventListener("click", () => {
            if(current_channel_display) {
                current_channel_display.style.display = "none";
            }
            current_channel_display = div;
            div.style.display = "";
        });
        channel.dom.row_status = row.querySelector(".channel-status");

        // make channel view
        const div = channel_template.cloneNode(true);
        channel.dom.div = div;

        div.querySelector(".prn-num").textContent = channel.prn_num;

        channel.dom.status = div.querySelector(".status");

        // cooldown
        channel.dom.search_cooldown = div.querySelector(".search-cooldown");
        channel.dom.cooldown = div.querySelector(".cooldown");

        // tracking stats
        channel.dom.tracking_stats = div.querySelector(".tracking-stats");
        channel.dom.tracking_doppler_freq = div.querySelector(".tracking-doppler-shift");

        // plotters
        channel.dom.iq_plotter = make_plotter({
            canvas: div.querySelector(".iq-plot"),
            num_datapoints: 200,
            series: [{color: "#ff0000", name: "I"}, {color: "#0000ff", name: "Q"}],
            time_step: 1/(CHIP_RATE*NUM_INTEGRATIONS_ACQ/PRN_PERIOD)
        });
        channel.dom.iq_plotter_2d = make_IQ_plotter(div.querySelector(".iq-constellation"), 20); 
        channel.dom.phase_plotter = make_plotter({
            canvas: div.querySelector(".phase-angle-plot"),
            num_datapoints: 800,
            series: [{color: "#0062ff", name: "Phase angle"}],
            time_step: 1/(CHIP_RATE*NUM_INTEGRATIONS_ACQ/PRN_PERIOD)
        });
        channel.dom.dll_err_plotter = make_plotter({
            canvas: div.querySelector(".dll-err-plot"),
            num_datapoints: 800,
            series: [{color: "#0062ff", name: "DLL error"}],
            time_step: 1/(CHIP_RATE*NUM_INTEGRATIONS_ACQ/PRN_PERIOD)
        });
        channel.dom.carrier_freq_plotter = make_plotter({
            canvas: div.querySelector(".carrier-freq-plot"), 
            num_datapoints: 800,
            series: [{color: "#0062ff", name: "Carrier frequency shift (Hz)"}],
            time_step: 1/(CHIP_RATE*NUM_INTEGRATIONS_ACQ/PRN_PERIOD),
            unlock_zero: true
        });
        channel.dom.code_freq_plotter = make_plotter({
            canvas: div.querySelector(".code-freq-plot"), 
            num_datapoints: 800,
            series: [{color: "#0062ff", name: "Code frequency (Hz)"}],
            time_step: 1/(CHIP_RATE*NUM_INTEGRATIONS_ACQ/PRN_PERIOD),
            unlock_zero: true
        });

        // IQ constellation plot
        channel.dom.iq_constellation_plot = div.querySelector(".iq-constellation");
        channel.dom.iq_constellation_plot_ctx = channel.dom.iq_constellation_plot.getContext("2d");
        
        // search progress
        channel.dom.search_progress = div.querySelector(".search-progress");
        channel.dom.num_integrations = div.querySelector(".num-integrations");

        // search results
        channel.dom.search_results = div.querySelector(".search-results");
        channel.dom.peak_ratio = div.querySelector(".peak-ratio");
        channel.dom.code_delay = div.querySelector(".code-delay");
        channel.dom.freq_shift = div.querySelector(".freq-shift");
        channel.dom.correls_plot = div.querySelector(".correls-plot");
        channel.dom.correls_plot_ctx = channel.dom.correls_plot.getContext("2d");
        channel.dom.correls_plot_raw = div.querySelector(".correls-plot-raw");
        channel.dom.correls_plot_raw_ctx = channel.dom.correls_plot_raw.getContext("2d");

        channel_view.append(div);

    }

    // make sure every canvas is sized correctly
    document.querySelectorAll("canvas").forEach(canvas => {
        canvas.style.width = `${canvas.width/window.devicePixelRatio}px`;
        canvas.style.height = `${canvas.height/window.devicePixelRatio}px`;
    });

};

/*
const plot_iq_constellation = channel => {

    const canvas = channel.dom.iq_constellation_plot, ctx = channel.dom.iq_constellation_plot_ctx;
    
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // draw guide lines
    ctx.strokeStyle = "rgba(0, 0, 0, 30%)";
    const nticks = 2;
    for(let i = 0; i < nticks; i++) {
        const dx = i/nticks*canvas.width/2;
        const dy = i/nticks*canvas.height/2;
        ctx.beginPath();
        ctx.moveTo(canvas.width/2 + dx, 0);
        ctx.lineTo(canvas.width/2 + dx, canvas.height);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(canvas.width/2 - dx, 0);
        ctx.lineTo(canvas.width/2 - dx, canvas.height);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, canvas.height/2 + dy);
        ctx.lineTo(canvas.width, canvas.height/2 + dy);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, canvas.height/2 - dy);
        ctx.lineTo(canvas.width, canvas.height/2 - dy);
        ctx.stroke();
    }

    for(const [I,Q] of channel.dom.iq_points_buf) {
        ctx.beginPath();
        ctx.arc(canvas.width/2 + I*CONSTELLATION_R, canvas.height/2 + Q*CONSTELLATION_R, 2, 0, 2 * Math.PI);
        ctx.fill();
    }

};
*/

const plot_correls_3D = (canvas, correls) => {
    
    const ctx = canvas.getContext("2d");

    const SIZE = 400;
    const YBASE = -50;

    const azimuth = 60/180*Math.PI;
    const declination = 30/180*Math.PI;
    //const azimuth = document.getElementById("azimuth").value;
    //const declination = document.getElementById("declination").value;

    const sin_phi = Math.sin(azimuth);
    const cos_phi = Math.cos(azimuth);
    const sin_theta = Math.sin(declination);
    const cos_theta = Math.cos(declination);
    const project = (x,y,z) => {
        const plane_x = -sin_phi * x + cos_phi * y;
        const plane_y = -cos_phi * sin_theta * x + -sin_phi * sin_theta * y + cos_theta * z;
        return [canvas.width/2 + plane_x, canvas.height/2 - plane_y];
    };

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // find minimum
    let min = Infinity;
    for(let i = 0; i < correls.length; i++) {
        for(let j = 0; j < correls[i].length; j++) {
            min = Math.min(min, correls[i][j]);
        }
    }

    const [start, end, direction] = azimuth > Math.PI ? [correls[0].length-1, -1, -1] : [0, correls[0].length, 1]; 
    for(let delay_bin = start; delay_bin != end; delay_bin += direction) {
        ctx.beginPath();
        for(let f_bin = 0; f_bin < correls.length; f_bin++) {

            const value = correls[f_bin][delay_bin];

            const x = (f_bin/correls.length - 0.5) * SIZE;
            const y = (delay_bin/correls[f_bin].length - 0.5) * SIZE;
            const z = (value-min)*10 + YBASE;
  
            //const [r,g,b] = colormap((value/avg)**2*0.1, VIRIDIS);
            //ctx.fillStyle = `rgb(${r*256},${g*256},${b*256})`;
            
            if(f_bin == 0) {
                ctx.moveTo(...project(x, y, YBASE));
            } 
            
            ctx.lineTo(...project(x,y,z));

            if(f_bin == correls.length - 1) {
                ctx.lineTo(...project(x, y, YBASE));
            }

        }

        ctx.closePath();
        ctx.strokeStyle = "rgba(0, 0, 0, 50%)";
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.stroke();
    }

};

const update_displays = () => {

    for(const channel of channels) {

        channel.dom.status.textContent = channel.state;
        channel.dom.row_status.textContent = channel.state;

        // show cooldown only when waiting
        if(channel.state == CHANNEL_STATE.NOT_FOUND) {
            channel.dom.search_cooldown.style.display = "";
            channel.dom.cooldown.textContent = channel.search_cooldown;
        } else {
            channel.dom.search_cooldown.style.display = "none";
        }

        // only show tracking stats when tracking loop is active
        if(channel.state == CHANNEL_STATE.TRACKING && !channel.reset_tracking) {
            
            channel.dom.tracking_stats.style.display = "";

            // update the tracking variables
            channel.dom.tracking_doppler_freq.textContent = channel.carrier_freq.toFixed(1);

            channel.dom.iq_plotter.plot();
            channel.dom.phase_plotter.plot();
            channel.dom.carrier_freq_plotter.plot();
            channel.dom.code_freq_plotter.plot();
            channel.dom.iq_plotter_2d.plot();
            channel.dom.dll_err_plotter.plot();

        } else {
            channel.dom.tracking_stats.style.display = "none";
        }

        // if acquisition data is available, show it
        if(channel.num_integrations > 0) {
            channel.dom.search_results.style.display = "none";
            channel.dom.search_progress.style.display = "";
            channel.dom.num_integrations.textContent = `${NUM_INTEGRATIONS_ACQ - channel.num_integrations} / ${NUM_INTEGRATIONS_ACQ}`;
        } else if(channel.num_integrations == 0) {
            
            channel.dom.search_results.style.display = "";
            channel.dom.search_progress.style.display = "none";
            channel.dom.peak_ratio.textContent = Number(channel.peak_ratio).toPrecision(3);
            channel.dom.code_delay.textContent = channel.acq_code_delay;
            channel.dom.freq_shift.textContent = channel.acq_freq_shift;

            if(channel.dom.correls_plot_stale) {
                plot_correls_3D(channel.dom.correls_plot, channel.correls);
                channel.dom.correls_plot_stale = false;
            }

        } 

    }

    document.getElementById("sample-rate").textContent = (SAMPLE_RATE/1e6).toPrecision(3);
    document.getElementById("acquisition-settings").textContent = `${NUM_INTEGRATIONS_ACQ} integration(s); frequency range = \xB1${FREQ_RANGE} Hz, step = ${FREQ_STEP} Hz; peak ratio threshold = ${PEAK_RATIO_THRESHOLD}`;
    document.getElementById("num-samples").textContent = num_samples;
    document.getElementById("real-time").textContent = (num_samples / SAMPLE_RATE).toFixed(2);

};

const tick = () => {
    fetch(`/samples?n=${encodeURIComponent(num_samples)}`)
        .then(resp => resp.json())
        .then(data => {
            if(data) {
                process_samples(data);
                update_displays();
                setTimeout(tick, 1000/RATE);
            }
        });
};

init_displays();
tick();