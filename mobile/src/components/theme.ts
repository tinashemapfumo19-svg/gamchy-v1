import { Platform, type TextStyle } from 'react-native';

/**
 * Gamchy design tokens: the brand's black and gold, laid out on Apple's Human Interface Guidelines
 * (grouped surfaces, the iOS text styles and an 8-point spacing grid).
 * iOS renders San Francisco (the system font); Android and the web use Inter, the closest open typeface.
 *
 * Brand: ink black for primary actions, logo gold as the accent. Gold is too light to read as text on white,
 * so gold text, links and selected states use goldText (contrast 5:1 on white).
 */
export const colors = {
  ink: '#111111',
  gold: '#E0B036', // logo gold
  goldLight: '#F5D07E', // logo highlight
  goldText: '#8A6410',
  goldSoft: 'rgba(224,176,54,0.16)',
  tint: '#8A6410', // interactive accent (links, selected tab, focus) = goldText
  tintSoft: 'rgba(224,176,54,0.16)',
  background: '#F4F3F0', // warm grouped background
  surface: '#FFFFFF', // secondarySystemGroupedBackground
  fill: 'rgba(118,118,128,0.12)', // tertiarySystemFill
  pressed: '#E5E5EA',
  label: '#000000',
  secondaryLabel: 'rgba(60,60,67,0.6)',
  tertiaryLabel: 'rgba(60,60,67,0.3)',
  separator: 'rgba(60,60,67,0.2)',
  green: '#34C759',
  greenText: '#248A3D',
  red: '#FF3B30',
  orange: '#FF9500',
  orangeText: '#C93400',
  indigo: '#5856D6',
  teal: '#30B0C7',
  gray: '#8E8E93',
  white: '#FFFFFF',
};

/** Translucent version of a hex colour, for tinted backgrounds. */
export const soft = (hex: string, alpha = 0.14) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
};

type Weight = 'regular' | 'medium' | 'semibold' | 'bold';
const INTER: Record<Weight, string> = {
  regular: 'Inter_400Regular', medium: 'Inter_500Medium', semibold: 'Inter_600SemiBold', bold: 'Inter_700Bold',
};
const WEIGHT: Record<Weight, TextStyle['fontWeight']> = { regular: '400', medium: '500', semibold: '600', bold: '700' };
export const interFonts = INTER;

const isIOS = Platform.OS === 'ios';
function style(size: number, lineHeight: number, weight: Weight, sfTracking: number, interTracking: number): TextStyle {
  return isIOS
    ? { fontSize: size, lineHeight, fontWeight: WEIGHT[weight], letterSpacing: sfTracking }
    : { fontSize: size, lineHeight, fontFamily: INTER[weight], letterSpacing: interTracking };
}

/** The iOS text styles (size / leading / weight), with tracking tuned per typeface. */
export const type = {
  largeTitle: style(34, 41, 'bold', 0.37, -0.9),
  title1: style(28, 34, 'bold', 0.36, -0.7),
  title2: style(22, 28, 'bold', 0.35, -0.45),
  title3: style(20, 25, 'semibold', 0.38, -0.35),
  headline: style(17, 22, 'semibold', -0.41, -0.25),
  body: style(17, 22, 'regular', -0.41, -0.25),
  callout: style(16, 21, 'regular', -0.32, -0.2),
  subheadline: style(15, 20, 'regular', -0.24, -0.15),
  footnote: style(13, 18, 'regular', -0.08, -0.05),
  caption1: style(12, 16, 'regular', 0, 0),
  caption2: style(11, 13, 'regular', 0.07, 0.05),
};
export type TypeVariant = keyof typeof type;

/** Same text style at a different weight. */
export const weight = (w: Weight): TextStyle => (isIOS ? { fontWeight: WEIGHT[w] } : { fontFamily: INTER[w] });

export const radius = { sm: 8, md: 12, lg: 16, xl: 22 };
export const space = (n: number) => n * 8;
