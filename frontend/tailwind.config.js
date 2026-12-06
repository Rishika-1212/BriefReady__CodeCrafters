/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#F7F5EE',
        sage: { DEFAULT: '#EEF0E6', deep: '#DDE4D0' },
        sand: { DEFAULT: '#F5EFE4', deep: '#EADFC8' },
        blush: { DEFAULT: '#F7E9E6', deep: '#EFCFC8' },
        butter: '#F4E6BE',
        forest: { DEFAULT: '#234634', dark: '#1A3527', soft: '#3A6B50', mist: '#E3EBDD' },
        ink: '#1C2420',
        muted: { DEFAULT: '#5C6660', soft: '#8A938D' },
        line: '#E2E0D6',
        ok: '#2F8F5B',
        warn: '#E58F2A',
        bad: '#D8453A',
      },
      fontFamily: {
        display: ['"Playfair Display"', 'Georgia', 'serif'],
        sans: ['"Plus Jakarta Sans"', 'Inter', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        soft: '0 1px 2px rgba(28,36,32,.04), 0 10px 28px -16px rgba(28,36,32,.18)',
        lift: '0 18px 40px -18px rgba(28,36,32,.28)',
      },
      keyframes: {
        pop: { '0%': { opacity: '0', transform: 'scale(.97) translateY(6px)' }, '100%': { opacity: '1', transform: 'none' } },
        slideIn: { '0%': { transform: 'translateX(24px)', opacity: '0' }, '100%': { transform: 'none', opacity: '1' } },
        pulseRing: { '0%': { boxShadow: '0 0 0 0 rgba(229,143,42,.45)' }, '100%': { boxShadow: '0 0 0 12px rgba(229,143,42,0)' } },
      },
      animation: {
        pop: 'pop .18s ease-out',
        slideIn: 'slideIn .22s ease-out',
        pulseRing: 'pulseRing 1.4s ease-out 2',
      },
    },
  },
  plugins: [],
};
