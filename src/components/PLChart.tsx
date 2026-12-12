'use client'

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

const COLORS = ['#3b82f6', '#f97316', '#22c55e', '#e11d48', '#a855f7', '#eab308', '#06b6d4', '#ec4899', '#84cc16', '#94a3b8', '#14b8a6', '#f43f5e']

export default function PLChart({
  players,
  series,
}: {
  players: { id: number; name: string; bot: boolean }[]
  series: { label: string; values: Record<number, number> }[]
}) {
  const data = series.map((s, i) => ({ i, label: s.label, ...Object.fromEntries(players.map((p) => [p.name, s.values[p.id] ?? 0])) }))
  return (
    <div style={{ width: '100%', height: 320 }}>
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#22304f" strokeDasharray="3 3" />
          <XAxis dataKey="i" stroke="#8494ab" fontSize={11} tickLine={false} />
          <YAxis stroke="#8494ab" fontSize={11} tickFormatter={(v) => `$${v}`} width={56} />
          <Tooltip
            contentStyle={{ background: '#131b30', border: '1px solid #22304f', borderRadius: 8, fontSize: 12 }}
            labelFormatter={(_, p) => (p?.[0]?.payload?.label as string) ?? ''}
            formatter={(v) => `$${Number(v).toFixed(0)}`}
            itemSorter={(item) => -Number(item.value)}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {players.map((p, i) => (
            <Line
              key={p.id}
              type="monotone"
              dataKey={p.name}
              stroke={COLORS[i % COLORS.length]}
              strokeWidth={p.bot ? 1 : 2}
              strokeDasharray={p.bot ? '4 3' : undefined}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
