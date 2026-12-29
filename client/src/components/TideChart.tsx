import { Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useMediaQuery } from "../hooks/useMediaQuery";
import type { SwellForecast, TideLevel } from "../types/conditions";
import type { RatingBand } from "../utils/rating-bands";

export interface TideChartProps {
    tideLevels: TideLevel[];
    // IANA zone of the station, e.g. "America/New_York". Times are shown in it.
    timeZone: string;
    // Called with the hovered point's timestamp (ms since 1970) as the cursor moves,
    // and with null when the cursor leaves the chart.
    onHoverTimeChange?: (timestamp: number | null) => void;
    // Optional coloured background bands (good / fair / poor) behind the tide curve.
    ratingBands?: RatingBand[];
    // Optional hourly swell forecast; its primary swell height is drawn as a line on a second y-axis.
    swellForecast?: SwellForecast[];
}

// How visible the tide curve (line and fill) is when the swell line is drawn over it: 0 = hidden, 1 = full.
const TIDE_OPACITY_WITH_SWELL = 0.4;
// How solid the hover panel's (tooltip's) background is, in percent: 0 = fully see-through, 100 = solid.
const TOOLTIP_BACKGROUND_PERCENT = 75;

// Below this width (phones) the chart switches to its compact layout.
const COMPACT_QUERY = "(max-width: 600px)";

// Sizes in px. A week of "Tue, 12/29" labels needs ~500 px, so on a phone the day labels shrink to
// the weekday ("Tue"; there's only one of each in a week) and the axes and margins give back width.
const LAYOUT = {
    regular: { height: 320, marginRight: 40, tideAxisWidth: 60, swellAxisWidth: 50 },
    compact: { height: 260, marginRight: 4, tideAxisWidth: 44, swellAxisWidth: 40 },
};

function TideChart({ tideLevels, timeZone, onHoverTimeChange, ratingBands = [], swellForecast = [] }: TideChartProps) {
    const compact = useMediaQuery(COMPACT_QUERY);
    const layout = compact ? LAYOUT.compact : LAYOUT.regular;

    // Primary swell height by timestamp, so each tide point can find its hour's swell.
    // A Map lookup is quicker than searching the array for every point.
    const swellByTime = new Map(
        swellForecast.map((hour) => [Date.parse(hour.time), hour.primarySwell?.heightFt ?? null]),
    );

    // Recharts can only space points by time if time is a number, so turn
    // each ISO string into milliseconds since 1970 (a "timestamp").
    // Recharts draws every series from one array, so each point carries both values.
    // swellFt is null where there's no forecast; the line leaves a gap there.
    const data = tideLevels.map((level) => {
        const timestamp = Date.parse(level.time);
        return {
            timestamp,
            height: level.height,
            swellFt: swellByTime.get(timestamp) ?? null,
        };
    });
    const hasSwell = data.some((point) => point.swellFt !== null);

    // Formatters that display a timestamp in the station's time zone.
    const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
    const dayFormat = new Intl.DateTimeFormat(
        "en-US",
        compact ? { timeZone, weekday: "short" } : { timeZone, weekday: "short", month: "numeric", day: "numeric" },
    );
    const fullFormat = new Intl.DateTimeFormat("en-US", {
        timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });

    // One tick per day, at the station's local midnight.
    const midnights = data
        .map((point) => point.timestamp)
        .filter((timestamp) => Number(hourFormat.format(timestamp)) === 0);

    return (
        <div className="tide-chart">
            <ResponsiveContainer width="100%" height={layout.height}>
                {/* ComposedChart (not AreaChart) so it can mix an Area and a Line. */}
                <ComposedChart
                    data={data}
                    margin={{ top: 10, right: layout.marginRight, bottom: 0, left: 0 }}
                    // Recharts tells us which data point is under the cursor (the same one the
                    // tooltip shows) as an index into `data`; we pass that point's time up.
                    onMouseMove={(state) => {
                        const point = data[Number(state.activeTooltipIndex)];
                        onHoverTimeChange?.(state.isTooltipActive && point ? point.timestamp : null);
                    }}
                    onMouseLeave={() => onHoverTimeChange?.(null)}
                >
                    <defs>
                        {/* Fill under the curve fades from the accent colour to transparent. */}
                        <linearGradient id="tide-fill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.35 }} />
                            <stop offset="100%" style={{ stopColor: "var(--accent)", stopOpacity: 0.02 }} />
                        </linearGradient>
                    </defs>
                    {/* Drawn first, so they sit behind the grid and the tide curve. No y1/y2 means the full
                        height. ifOverflow="hidden" clips the last band, which ends an hour after the data. */}
                    {ratingBands.map((band) => (
                        <ReferenceArea
                            key={band.start}
                            x1={band.start}
                            x2={band.end}
                            ifOverflow="hidden"
                            className={`rating-band rating-band--${band.rating}`}
                        />
                    ))}
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis
                        dataKey="timestamp"
                        type="number"
                        scale="time"
                        domain={["dataMin", "dataMax"]}
                        ticks={midnights}
                        // Show every midnight. By default Recharts nudges the last
                        // label inside the axis and hides any label it then overlaps.
                        interval={0}
                        tickFormatter={(timestamp: number) => dayFormat.format(timestamp)}
                    />
                    <YAxis unit=" ft" width={layout.tideAxisWidth} />
                    {/* A second scale on the right: swell height isn't the same kind of feet as tide
                        (feet above low water), and is often larger. Series pick their axis by yAxisId. */}
                    {hasSwell && (
                        <YAxis yAxisId="swell" orientation="right" unit=" ft" width={layout.swellAxisWidth} />
                    )}
                    <Tooltip
                        labelFormatter={(timestamp) => fullFormat.format(timestamp as number)}
                        // Called once per series; `name` is the series' name prop.
                        formatter={(value, name) => [`${value} ft`, name]}
                        contentStyle={{
                            // The surface colour mixed with transparent: only the background is see-through,
                            // so the chart shows behind the panel while the text stays solid.
                            background: `color-mix(in srgb, var(--surface) ${TOOLTIP_BACKGROUND_PERCENT}%, transparent)`,
                            border: "1px solid var(--border)",
                            borderRadius: 8,
                            boxShadow: "var(--shadow)",
                        }}
                        labelStyle={{ color: "var(--text-h)", fontWeight: 600 }}
                    />
                    {/* stroke here only colours the tooltip text (HTML, where var() works);
                        the SVG line colours come from App.css. */}
                    <Area
                        type="monotone"
                        dataKey="height"
                        name="Tide"
                        stroke="var(--accent)"
                        strokeWidth={2}
                        fill="url(#tide-fill)"
                        // With swell on top, the tide fades into the background and the hover dot
                        // moves to the swell line. Without swell, the tide stays as it was.
                        strokeOpacity={hasSwell ? TIDE_OPACITY_WITH_SWELL : 1}
                        fillOpacity={hasSwell ? TIDE_OPACITY_WITH_SWELL : 1}
                        activeDot={!hasSwell}
                    />
                    {hasSwell && (
                        <Line
                            yAxisId="swell"
                            type="monotone"
                            dataKey="swellFt"
                            name="Primary swell"
                            stroke="var(--swell)"
                            strokeWidth={2}
                            dot={false}
                            // The hover dot; the class lets App.css colour it violet instead of the accent.
                            activeDot={{ className: "swell-dot" }}
                        />
                    )}
                </ComposedChart>
            </ResponsiveContainer>
        </div>
    );
}

export default TideChart
