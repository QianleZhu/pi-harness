import { AreaChart } from "@agile-avocation/ui-pro/area-chart";
import { BarChart } from "@agile-avocation/ui-pro/bar-chart";
import { LineChart } from "@agile-avocation/ui-pro/line-chart";
import { PieChart } from "@agile-avocation/ui-pro/pie-chart";
import {
  type GenerativeUiChartDatum,
  GenerativeUiChartType,
} from "@pi-harness/agent-runtime/generative-ui";
import { memo, useMemo } from "react";

const PIE_SERIES_COLORS = [
  "var(--accent)",
  "var(--success)",
  "var(--warning)",
  "var(--danger)",
  "var(--muted)",
] as const;

export interface GenerativeUiChartProps {
  chartType: GenerativeUiChartType;
  data: readonly GenerativeUiChartDatum[];
  title?: string;
}

export const GenerativeUiChart = memo(function GenerativeUiChart({
  chartType,
  data,
  title,
}: GenerativeUiChartProps) {
  const chartData = useMemo(
    () => data.map((item) => ({ label: item.label, value: item.value })),
    [data],
  );

  if (chartData.length === 0) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl bg-surface text-xs text-muted">
        暂无图表数据
      </div>
    );
  }

  return (
    <figure className="w-full min-w-0">
      {title ? (
        <figcaption className="mb-3 text-sm font-medium text-foreground">{title}</figcaption>
      ) : null}
      {chartType === GenerativeUiChartType.LINE ? (
        <LineChart
          data={chartData}
          height={220}
          margin={{ bottom: 0, left: -16, right: 8, top: 8 }}
        >
          <LineChart.Grid vertical={false} />
          <LineChart.XAxis dataKey="label" />
          <LineChart.YAxis />
          <LineChart.Line
            dataKey="value"
            dot={{ r: 3 }}
            isAnimationActive={false}
            stroke="var(--accent)"
            strokeWidth={2}
            type="monotone"
          />
          <LineChart.Tooltip content={<LineChart.TooltipContent />} />
        </LineChart>
      ) : chartType === GenerativeUiChartType.AREA ? (
        <AreaChart
          data={chartData}
          height={220}
          margin={{ bottom: 0, left: -16, right: 8, top: 8 }}
        >
          <AreaChart.Grid vertical={false} />
          <AreaChart.XAxis dataKey="label" />
          <AreaChart.YAxis />
          <AreaChart.Area
            dataKey="value"
            fill="var(--accent)"
            fillOpacity={0.16}
            isAnimationActive={false}
            stroke="var(--accent)"
            strokeWidth={2}
            type="monotone"
          />
          <AreaChart.Tooltip content={<AreaChart.TooltipContent />} />
        </AreaChart>
      ) : chartType === GenerativeUiChartType.PIE ? (
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center">
          <div className="w-full max-w-[240px] shrink-0">
            <PieChart height={200}>
              <PieChart.Pie
                cx="50%"
                cy="50%"
                data={chartData}
                dataKey="value"
                innerRadius={48}
                isAnimationActive={false}
                nameKey="label"
                outerRadius={80}
                paddingAngle={2}
              >
                {chartData.map((entry, index) => (
                  <PieChart.Cell
                    fill={PIE_SERIES_COLORS[index % PIE_SERIES_COLORS.length] ?? "var(--accent)"}
                    key={`${entry.label}-${index}`}
                  />
                ))}
              </PieChart.Pie>
              <PieChart.Tooltip content={<PieChart.TooltipContent />} />
            </PieChart>
          </div>
          <ul className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
            {chartData.map((entry, index) => (
              <li
                className="flex items-center justify-between gap-2"
                key={`${entry.label}-${index}`}
              >
                <span className="flex min-w-0 items-center gap-2 text-muted">
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        PIE_SERIES_COLORS[index % PIE_SERIES_COLORS.length] ?? "var(--accent)",
                    }}
                  />
                  <span className="truncate">{entry.label}</span>
                </span>
                <span className="shrink-0 font-medium tabular-nums text-foreground">
                  {entry.value}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <BarChart data={chartData} height={220} margin={{ bottom: 0, left: -16, right: 8, top: 8 }}>
          <BarChart.Grid vertical={false} />
          <BarChart.XAxis dataKey="label" />
          <BarChart.YAxis />
          <BarChart.Bar
            dataKey="value"
            fill="var(--accent)"
            isAnimationActive={false}
            radius={[6, 6, 0, 0]}
          />
          <BarChart.Tooltip content={<BarChart.TooltipContent />} />
        </BarChart>
      )}
    </figure>
  );
});
