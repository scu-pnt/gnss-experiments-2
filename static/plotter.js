const calc_tick_size = (size_pixels, data_range, target) => {
    
    const max_step_order = 10**Math.ceil(Math.log10(data_range));
    let tick_step = null, best_step_size_score = Infinity;

    for(const step_size of [0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5]) {

        const step = step_size * max_step_order;
        const y_size = step/data_range * size_pixels;

        // rank step sizes by how close they are to the target size
        const score = Math.abs(y_size - target);
        if(score < best_step_size_score) {
            tick_step = step;
            best_step_size_score = score;
        }

    }

    return tick_step;

};

const round_labels = (value, step) => {

    

};

// draw basic plot outline
const draw_plot_skeleton = (ctx, {x_margin_left, x_margin_right, y_margin_top, y_margin_bottom, x_min, x_max, y_min, y_max, x_tick_size, y_tick_size}) => {
    
    const canvas = ctx.canvas;

    // default to 1:1 aspect ratio if x axis sizes are underspecified
    const graph_height = canvas.height - y_margin_top - y_margin_bottom;
    const graph_width = x_margin_right ? (canvas.width - x_margin_left - x_margin_right) : graph_height;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // draw outline
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1;
    ctx.strokeRect(x_margin_left, y_margin_top, graph_width, graph_height);

    // draw x ticks and guidelines
    const x_tick_step = calc_tick_size(graph_width, x_max - x_min, x_tick_size);
    const xi_min = Math.floor(x_min/x_tick_step);
    const xi_max = Math.floor(x_max/x_tick_step);
    for(let i = xi_min; i <= xi_max; i++) {

        const x_value = i*x_tick_step;
        const screen_x = x_margin_left + graph_width * (x_value - x_min)/(x_max-x_min);
        if(screen_x < x_margin_left - 1 || screen_x > x_margin_left + graph_width + 1) {
            continue;
        }

        // draw vertical guide
        ctx.strokeStyle = "rgba(0, 0, 0, 15%)";
        ctx.beginPath();
        ctx.moveTo(screen_x, y_margin_top);
        ctx.lineTo(screen_x, canvas.height - y_margin_bottom);
        ctx.stroke();

        // draw label
        ctx.font = "16px sans-serif";
        ctx.fillStyle = "#000000";
        ctx.textAlign = "center";
        ctx.fillText(x_value.toPrecision(2), screen_x, canvas.height - y_margin_bottom + 16);

        // draw 'notch'
        const NOTCH_SIZE = 5;
        ctx.strokeStyle = "#000000";
        ctx.beginPath();
        ctx.moveTo(screen_x, y_margin_top);
        ctx.lineTo(screen_x, y_margin_top + NOTCH_SIZE);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(screen_x, canvas.height - y_margin_bottom);
        ctx.lineTo(screen_x, canvas.height - y_margin_bottom - NOTCH_SIZE);
        ctx.stroke();

    }

    // draw y ticks and guidelines
    const y_tick_step = calc_tick_size(graph_height, y_max - y_min, y_tick_size);
    const yi_min = Math.floor(y_min/y_tick_step);
    const yi_max = Math.ceil(y_max/y_tick_step);
    for(let i = yi_min; i <= yi_max; i++) {
        
        ctx.strokeStyle = "rgba(0, 0, 0, 15%)";

        const y_value = i*y_tick_step;
        const screen_y = y_margin_top + graph_height * (1 - (y_value - y_min)/(y_max-y_min));
        if(screen_y < y_margin_top - 0.5 || screen_y > canvas.height - y_margin_bottom + 0.5) {
            continue;
        }

        // draw horizontal guide
        ctx.beginPath();
        ctx.moveTo(x_margin_left, screen_y);
        ctx.lineTo(x_margin_left + graph_width, screen_y);
        ctx.stroke();

        // draw label
        ctx.font = "16px sans-serif";
        ctx.fillStyle = "#000000";
        ctx.textAlign = "right";
        ctx.fillText(y_value, x_margin_left - 5, screen_y + 6);

        // draw 'notch'
        const NOTCH_SIZE = 5;
        ctx.strokeStyle = "#000000";
        ctx.beginPath();
        ctx.moveTo(x_margin_left, screen_y);
        ctx.lineTo(x_margin_left + NOTCH_SIZE, screen_y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x_margin_left + graph_width, screen_y);
        ctx.lineTo(x_margin_left + graph_width - NOTCH_SIZE, screen_y);
        ctx.stroke();

    }

    return [graph_width, graph_height];

};

const make_plotter = ({canvas, num_datapoints, series, unlock_zero, time_step}) => {

    const ctx = canvas.getContext("2d");
    ctx.translate(0.5, 0.5);

    const num_series = series.length;
    const series_data = new Array(num_series);
    let plots_stale = false;
    for(let i = 0; i < num_series; i++) {
        series_data[i] = [];
    }

    const X_MARGIN_LEFT = 80;
    const X_MARGIN_RIGHT = 10;
    const Y_MARGIN_TOP = 25;
    const Y_MARGIN_BOTTOM = 20;

    // keep track of time
    let total_points = 0;

    return {
        add_data: (...points) => {
            if(points.length != num_series) {
                throw new Error(`Expected ${num_series} datapoints, got ${points.length}`);
            }
            for(let i = 0; i < points.length; i++) {
                let y = Number(points[i]);
                if(isNaN(y)) {
                    y = 0;
                }
                series_data[i].push(y);
                if(series_data[i].length == num_datapoints) {
                    series_data[i].shift();
                }
            }
            plots_stale = true;
            total_points++;
        },
        plot: () => {

            if(!canvas.checkVisibility() || !plots_stale) {
                return;
            }

            // find highest and lowest datapoint
            let upper = -Infinity;
            let lower = Infinity;
            for(const data of series_data) {
                for(const y of data) {
                    upper = Math.max(upper, y);
                    lower = Math.min(lower, y);
                }
            }

            // if data has zero range, set a default range
            if(upper == lower) {
                upper = upper + 1;
                lower = lower - 1;
            }

            // expand the range slightly 
            const range = upper-lower;
            upper += range * 0.1;
            lower -= range * 0.1;
 
            // if zero is to be fixed at center, make the range symmetric about 0
            if(!unlock_zero) {
                upper = Math.max(Math.abs(upper), Math.abs(lower));
                lower = -upper;
            }

            const calc_screen_y = value => Y_MARGIN_TOP + (canvas.height - Y_MARGIN_TOP - Y_MARGIN_BOTTOM)*(1 - (value-lower)/(upper-lower));
            const calc_screen_x = x_normalized => x_normalized * (canvas.width - X_MARGIN_LEFT - X_MARGIN_RIGHT) + X_MARGIN_LEFT;

            const t_cur = total_points * time_step;
            const t_left = (total_points - series_data[0].length) * time_step;

            draw_plot_skeleton(ctx, {
                x_margin_left: X_MARGIN_LEFT,
                x_margin_right: X_MARGIN_RIGHT,
                y_margin_top: Y_MARGIN_TOP,
                y_margin_bottom: Y_MARGIN_BOTTOM,
                x_min: t_left,
                x_max: t_cur,
                y_min: lower,
                y_max: upper,
                x_tick_size: 200,
                y_tick_size: 50
            })

            // draw series traces
            for(let i = 0; i < series_data.length; i++) {
                const data = series_data[i];
                ctx.strokeStyle = series[i].color;
                ctx.beginPath();
                for(let i = 0; i < data.length; i++) {
                    const value = data[i];
                    const x = calc_screen_x(i/data.length);
                    const y = calc_screen_y(value);
                    if(i == 0)
                        ctx.moveTo(x, y);
                    else
                        ctx.lineTo(x, y);
                }
                ctx.stroke();   
            }

            // draw legend
            let legend_x = X_MARGIN_LEFT + 10;
            const legend_y = 6;
            ctx.lineWidth = 2;
            for(let i = 0; i < series.length; i++) {
                
                ctx.strokeStyle = series[i].color;
                ctx.beginPath();
                ctx.moveTo(legend_x, legend_y + 6);
                ctx.lineTo(legend_x+18, legend_y + 6);
                ctx.stroke();
                legend_x += 25;

                const text_width = ctx.measureText(series[i].name).width;
                ctx.textAlign = "left";
                ctx.fillStyle = "#000000";
                ctx.font = "16px sans-serif";
                ctx.fillText(series[i].name, legend_x, legend_y + 10);
                legend_x += text_width + 20;

            }

            plots_stale = false;

        }
    };

};

const make_IQ_plotter = (canvas, history_depth) => {

    const ctx = canvas.getContext("2d");
    ctx.translate(0.5, 0.5);

    const X_MARGIN_LEFT = 40;
    const Y_MARGIN_TOP = 25;
    const Y_MARGIN_BOTTOM = 20;
    const points = [];

    const RANGE = 10;

    return {
        add_data: ([I,Q]) => {
            points.push([I,Q]);
            if(points.length > history_depth) {
                points.shift();
            }
        },
        plot: () => {

            const [graph_width, graph_height] = draw_plot_skeleton(ctx, {
                x_margin_left: X_MARGIN_LEFT,
                y_margin_top: Y_MARGIN_TOP,
                y_margin_bottom: Y_MARGIN_BOTTOM,
                x_min: -RANGE,
                x_max: RANGE, 
                y_min: -RANGE,
                y_max: RANGE,
                x_tick_size: 50,
                y_tick_size: 50
            });

            for(let i = 0; i < points.length; i++) {
                const [I,Q] = points[i];
                let radius = null;
                if(i == points.length - 1) {
                    ctx.fillStyle = "#ff0000";
                    radius = 3;
                } else {
                    ctx.fillStyle = "#888888";
                    radius = 2;
                }
                ctx.beginPath();
                ctx.arc(X_MARGIN_LEFT + graph_width*(0.5 + I/RANGE/2), Y_MARGIN_TOP + graph_height*(0.5 - Q/RANGE/2), radius, 0, 2 * Math.PI);
                ctx.fill();
            }            

        }
    };

};