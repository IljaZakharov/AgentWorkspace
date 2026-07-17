import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        graphite: 'var(--graphite)',
        indigo: {
          DEFAULT: 'var(--indigo)',
          soft: 'var(--indigo-soft)',
          glow: 'var(--indigo-glow)',
        },
        presence: 'var(--presence)',
        danger: 'var(--danger)',
        ink: 'var(--ink)',
        muted: 'var(--muted)',
        hint: 'var(--hint)',
      },
      borderRadius: {
        card: '10px',
        panel: '14px',
        pill: '18px',
      },
      boxShadow: {
        chrome: 'var(--chrome-shadow)',
        card: '0 6px 20px rgba(0,0,0,0.10)',
      },
      transitionDuration: {
        fast: '120ms',
        normal: '250ms',
      },
    },
  },
  plugins: [],
} satisfies Config;
