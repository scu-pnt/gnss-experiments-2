// unlock_zero: follow the data instead of fixing y=0 at the middle
const make_plotter = (canvas, num_datapoints, series, unlock_zero) => {

    const ctx = canvas.getContext("2d");

    const num_series = series.length;
    const series_data = new Array(num_series);
    let plots_stale = false;
    for(let i = 0; i < num_series; i++) {
        series_data[i] = new Array(num_datapoints).fill(0);
    }

    const Y_MARGIN_TOP = 10;
    const Y_MARGIN_BOTTOM = 30;
    const TARGET_STEP_SIZE = 50;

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
                series_data[i].shift();
            }
            plots_stale = true;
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
 
            // if zero is to be fixed at center, make the range symmetric about 0
            if(!unlock_zero) {
                upper = Math.max(Math.abs(upper), Math.abs(lower));
                lower = -upper;
            }

            const range = upper-lower;
            const calc_screen_y = value => Y_MARGIN_TOP + (canvas.height - Y_MARGIN_TOP - Y_MARGIN_BOTTOM)*(1 - (value-lower)/(upper-lower));
            const calc_screen_x = x_normalized => x_normalized * (canvas.width - X_MARGIN) + X_MARGIN;

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // tick selection logic: find a 'nice' step (e.g. 0.001, 0.2, 10) that fits well within the range of our data
            // we us the order of magnitude of the range as an upper bound
            const max_step_order = 10**Math.ceil(Math.log10(range));
            let tick_step = null, best_step_size_score = Infinity;
            for(const step_size of [0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5]) {

                const step = step_size * max_step_order;
                const y_size = calc_screen_y(0) - calc_screen_y(step);

                // rank step sizes by how close they are to the target size
                const score = Math.abs(y_size - TARGET_STEP_SIZE);
                if(score < best_step_size_score) {
                    tick_step = step;
                    best_step_size_score = score;
                }

            }

            // leave space at the left
            const X_MARGIN = 40;

            // draw the tick guidelines
            const i_min = Math.floor(lower/tick_step);
            const i_max = Math.ceil(upper/tick_step);
            for(let i = i_min; i < i_max; i++) {
                
                // draw the zero level extra bold
                if(i == 0)
                    ctx.strokeStyle = "rgba(0, 0, 0, 25%)";
                else
                    ctx.strokeStyle = "rgba(0, 0, 0, 10%)";

                const value = i*tick_step;
                const screenY = calc_screen_y(value);
                if(screenY < Y_MARGIN_TOP || screenY > canvas.height - Y_MARGIN_BOTTOM) {
                    continue;
                }

                // draw horizontal guide
                ctx.beginPath();
                ctx.moveTo(X_MARGIN, screenY);
                ctx.lineTo(canvas.width, screenY);
                ctx.stroke();

                // draw label
                ctx.font = "12px sans-serif";
                ctx.fillStyle = "rgba(0, 0, 0, 50%)";
                ctx.textAlign = "right";
                ctx.fillText(value, X_MARGIN - 3, screenY + 4);

            }
        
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

            // draw guide
            let legend_x = X_MARGIN;
            const legend_y = canvas.height - Y_MARGIN_BOTTOM/2;
            for(let i = 0; i < series.length; i++) {
                
                ctx.strokeStyle = series[i].color;
                ctx.beginPath();
                ctx.moveTo(legend_x, legend_y);
                ctx.lineTo(legend_x+10, legend_y);
                ctx.stroke();
                legend_x += 15;

                const text_width = ctx.measureText(series[i].name).width;
                ctx.textAlign = "left";
                ctx.fillStyle = "#000000";
                ctx.font = "12px sans-serif";
                ctx.fillText(series[i].name, legend_x, legend_y + 4);
                legend_x += text_width + 10;

            }

        }
    };

};
