import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS, formatVndShort } from '../theme';
import { PriceHistoryPoint } from '../types';

export const PriceSparkline: React.FC<{
  history: PriceHistoryPoint[];
  lowestPriceVnd: number;
  highestPriceVnd: number;
  targetPriceVnd: number | null;
}> = ({ history, lowestPriceVnd, highestPriceVnd, targetPriceVnd }) => {
  const points = [...history].reverse().slice(-14);
  if (points.length < 2) return null;

  const prices = points.map((p) => p.priceVnd);
  const min = Math.min(...prices, lowestPriceVnd);
  const max = Math.max(...prices, highestPriceVnd);
  const span = max - min;
  const chartHeight = 44;

  const targetBottom =
    targetPriceVnd !== null && span > 0 && targetPriceVnd >= min && targetPriceVnd <= max
      ? Math.round(((targetPriceVnd - min) / span) * (chartHeight - 12) + 10)
      : null;

  const firstDate = points[0].recordedDate.slice(5);
  const lastDate = points[points.length - 1].recordedDate.slice(5);

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>Biểu đồ biến động ({points.length} mốc)</Text>
        <Text style={styles.rangeText}>
          Cao: {formatVndShort(max)} • Thấp: {formatVndShort(min)}
        </Text>
      </View>

      <View style={[styles.chartArea, { height: chartHeight }]}>
        {targetBottom !== null && <View style={[styles.targetLine, { bottom: targetBottom }]} />}
        {points.map((pt, idx) => {
          const prev = idx > 0 ? points[idx - 1] : null;
          const barHeight =
            span <= 0
              ? 22
              : Math.max(8, Math.round(((pt.priceVnd - min) / span) * (chartHeight - 12) + 10));

          let barColor = '#9CA3AF';
          if (prev && pt.priceVnd > prev.priceVnd) {
            barColor = COLORS.danger;
          } else if (pt.priceVnd <= lowestPriceVnd || (prev && pt.priceVnd < prev.priceVnd)) {
            barColor = COLORS.success;
          } else if (idx === points.length - 1) {
            barColor = COLORS.primary;
          }

          return (
            <View key={pt.id ?? idx} style={styles.barCol}>
              <View style={[styles.dot, { backgroundColor: barColor }]} />
              <View
                style={[
                  styles.bar,
                  {
                    height: Math.max(4, barHeight - 6),
                    backgroundColor: barColor,
                    opacity: idx === points.length - 1 ? 1 : 0.72,
                  },
                ]}
              />
            </View>
          );
        })}
      </View>

      <View style={styles.axisRow}>
        <Text style={styles.axisText}>{firstDate}</Text>
        {targetBottom !== null ? (
          <Text style={[styles.axisText, { color: COLORS.success }]}>
            --- Mục tiêu {formatVndShort(targetPriceVnd)}
          </Text>
        ) : null}
        <Text style={styles.axisText}>{lastDate}</Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: { fontSize: 10, fontWeight: '700', color: COLORS.textSecondary },
  rangeText: { fontSize: 10, fontWeight: '600', color: COLORS.textMuted },
  chartArea: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 4,
    paddingTop: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  targetLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.success,
    zIndex: 1,
  },
  barCol: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 2,
  },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 999,
  },
  bar: {
    width: '62%',
    maxWidth: 12,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  axisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  axisText: { fontSize: 9, color: COLORS.textMuted, fontWeight: '600' },
});
