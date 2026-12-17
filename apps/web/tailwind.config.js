/** @type {import('tailwindcss').Config} */
// Every colour is a token from src/styles/base.css (light in :root, dark in body.dark).
// The slate, emerald, amber, rose and blue scales point at those tokens too, so a class
// like text-slate-500 or bg-emerald-50 follows the theme without any dark-mode override.
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const neutral = {
  50: v('subtle'), 100: v('subtle-2'), 200: v('line'), 300: v('line-strong'),
  400: v('ink-3'), 500: v('ink-3'), 600: v('ink-2'), 700: v('ink-2'),
  800: v('ink'), 900: v('ink'), 950: v('ink'),
};
// 50-100 tint, 200-300 hairline, 400-500 marks and dots, 600 text on a surface,
// 700-900 text on the tint, solid a filled button that carries white text.
const state = (s) => ({
  50: v(`${s}-soft`), 100: v(`${s}-soft`), 200: v(`${s}-line`), 300: v(`${s}-line`),
  400: v(`${s}-mid`), 500: v(`${s}-mid`), 600: v(`${s}-text`),
  700: v(`${s}-ink`), 800: v(`${s}-ink`), 900: v(`${s}-ink`), solid: v(`${s}-solid`),
});

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: v('canvas'),
        surface: v('surface'),
        subtle: v('subtle'),
        line: { DEFAULT: v('line'), strong: v('line-strong') },
        ink: { DEFAULT: v('ink'), 2: v('ink-2'), 3: v('ink-3') },
        brand: { deep: v('brand-deep'), 'deep-2': v('brand-deep-2'), glow: v('brand-glow') },
        age: { 1: v('age-1'), 2: v('age-2'), 3: v('age-3'), 4: v('age-4'), 5: v('age-5'), 6: v('age-6'), none: v('age-none') },
        accent: { DEFAULT: v('accent'), hover: v('accent-hover'), fill: v('accent-fill'), 'fill-hover': v('accent-fill-hover'), soft: v('accent-soft'), text: v('accent-text') },
        slate: neutral,
        gray: neutral,
        emerald: state('ok'),
        green: state('ok'),
        teal: state('ok'),
        amber: state('warn'),
        yellow: state('warn'),
        orange: state('warn'),
        rose: state('danger'),
        red: state('danger'),
        pink: state('danger'),
        blue: state('info'),
        indigo: state('info'),
        sky: state('info'),
        purple: state('info'),
        violet: state('info'),
      },
      fontFamily: {
        sans: ['"Geist Variable"', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['"Geist Mono Variable"', 'ui-monospace', 'SFMono-Regular', 'Consolas', 'monospace'],
      },
      borderRadius: {
        xl: '10px',
        '2xl': '12px',
        '3xl': '16px',
      },
      boxShadow: {
        sm: '0 1px 2px rgb(var(--shadow) / 0.06)',
        DEFAULT: '0 1px 3px rgb(var(--shadow) / 0.08), 0 1px 2px rgb(var(--shadow) / 0.04)',
        md: '0 4px 12px -2px rgb(var(--shadow) / 0.10), 0 2px 4px rgb(var(--shadow) / 0.04)',
        lg: '0 12px 28px -8px rgb(var(--shadow) / 0.16), 0 4px 8px rgb(var(--shadow) / 0.04)',
        xl: '0 20px 40px -12px rgb(var(--shadow) / 0.22)',
        '2xl': '0 28px 56px -16px rgb(var(--shadow) / 0.28)',
      },
      transitionTimingFunction: { out: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    },
  },
  plugins: [],
};
