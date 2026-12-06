import { cn } from '../lib/utils';

export function LeafLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('h-7 w-7', className)} aria-hidden>
      <path d="M16 28C8 26 4.5 18 6 8c8 .6 12.6 6 10 20z" fill="#3F7A57" />
      <path d="M16 28c-2.6-13.8 2-19.4 10-20 1.6 10-2 18-10 20z" fill="#234634" />
      <path d="M16 27V12" stroke="#F7F5EE" strokeWidth="1.3" strokeLinecap="round" opacity=".7" />
    </svg>
  );
}

export function WaveBackdrop({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 1200 260" preserveAspectRatio="none" className={cn('pointer-events-none', className)} aria-hidden>
      <defs>
        <linearGradient id="wave" x1="0" x2="1">
          <stop offset="0" stopColor="#F7F5EE" stopOpacity="0" />
          <stop offset=".45" stopColor="#E5EBD8" stopOpacity=".9" />
          <stop offset="1" stopColor="#EEF0E6" stopOpacity=".6" />
        </linearGradient>
      </defs>
      <path d="M0 150 C 200 110, 340 190, 560 130 S 900 20, 1200 60 L1200 0 L0 0 Z" fill="url(#wave)" />
    </svg>
  );
}

export function HeroArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 560 230" className={cn('', className)} aria-hidden>
      {/* geometric tile block */}
      <g transform="translate(364 0)">
        <rect x="0" y="0" width="64" height="64" fill="#F0E4CF" />
        <rect x="64" y="0" width="64" height="64" fill="#F2A65E" />
        <path d="M128 0h64v64h-64A64 64 0 0 1 128 0z" fill="#2F8F5B" />
        <path d="M0 64h64L0 128z" fill="#234634" />
        <rect x="64" y="64" width="64" height="64" fill="#F7F5EE" />
        <circle cx="96" cy="96" r="24" fill="#4C8D68" />
        <rect x="128" y="64" width="64" height="64" fill="#1F5A3B" />
        <path d="M128 128a64 64 0 0 1 64-64v64z" fill="#2F8F5B" opacity=".0" />
        <rect x="0" y="128" width="64" height="62" fill="#D9E5CF" />
        <path d="M64 190V128a62 62 0 0 1 62 62z" fill="#234634" />
        <rect x="128" y="128" width="64" height="62" fill="#EADFC8" />
        <path d="M144 176c0-14 8-24 30-26 0 16-10 28-30 26z" fill="#2F8F5B" />
        <path d="M0 0h192v190H0z" fill="none" stroke="#C9D5C0" strokeWidth="1" />
      </g>
      {/* laptop line drawing */}
      <g stroke="#234634" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" fill="none">
        <path d="M66 44 L252 30 L262 156 L84 174 Z" fill="#FBFAF5" />
        <path d="M30 188 L84 174 L262 156 L318 182 Q320 192 308 194 L44 202 Q28 200 30 188 Z" fill="#F7F5EE" />
        <path d="M96 184 L252 170 M108 191 L270 177" strokeWidth="2" opacity=".55" />
      </g>
      <path d="M150 74l50-3 4 42-48 4z" fill="none" />
      <path d="M142 70 L142 118 L186 94 Z" fill="#234634" transform="translate(6 -2) rotate(-4 160 94)" />
    </svg>
  );
}

export function DemoArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 130" className={cn('', className)} aria-hidden>
      <path d="M20 118h280" stroke="#CFCBBB" strokeWidth="2" strokeLinecap="round" />
      {/* plant pots */}
      <rect x="30" y="92" width="26" height="26" rx="4" fill="#3F7A57" />
      <path d="M43 92V66M43 76c-10-2-14-10-14-18 9 0 14 6 14 18zM43 70c8-2 12-8 12-16-8 0-12 6-12 16z" stroke="#2F8F5B" strokeWidth="2" fill="#7FB38F" />
      <rect x="92" y="96" width="30" height="22" rx="5" fill="#234634" />
      <path d="M107 96V72M107 84c-9-1-14-8-14-16 8 0 14 5 14 16zM107 78c8-1 13-7 13-15-8 0-13 5-13 15z" stroke="#2F8F5B" strokeWidth="2" fill="#7FB38F" />
      {/* laptop */}
      <path d="M170 34l92-4 6 66-92 6z" fill="#FBFAF5" stroke="#234634" strokeWidth="3" strokeLinejoin="round" />
      <path d="M156 106l102-6 52 8c3 5-2 9-8 9H168c-12 0-16-6-12-11z" fill="#F7F5EE" stroke="#234634" strokeWidth="3" strokeLinejoin="round" />
      <path d="M232 58l-6 20 17 3-9 18 20-24-17-3z" fill="#2F8F5B" />
      <g stroke="#234634" strokeWidth="2" strokeLinecap="round">
        <path d="M286 20l6-10M298 34l12-4M302 52l12 4" />
      </g>
    </svg>
  );
}

export function SprigArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 90 110" className={cn('', className)} aria-hidden>
      <path d="M45 108V30" stroke="#5E8F6E" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M45 34C30 30 24 16 28 4c14 2 22 14 17 30z" fill="#4C7F5E" />
      <path d="M45 52c14-2 24-12 24-26-14 0-24 10-24 26z" fill="#2F6B47" />
      <path d="M45 72C30 70 22 60 22 46c14 0 23 10 23 26z" fill="#6A9E7A" />
      <path d="M45 88c12-2 20-10 20-22-12 0-20 8-20 22z" fill="#3F7A57" />
    </svg>
  );
}

export function AuthArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 420 420" className={cn('', className)} aria-hidden>
      <g opacity=".95">
        <circle cx="300" cy="120" r="150" fill="#2D5A41" />
        <circle cx="90" cy="340" r="120" fill="#1D3D2C" />
      </g>
      <g transform="translate(60 40)">
        <path d="M160 340V120" stroke="#A9CDB3" strokeWidth="4" strokeLinecap="round" />
        <path d="M160 130C110 120 90 70 104 22c50 6 74 50 56 108z" fill="#4C8D68" />
        <path d="M160 190c52-6 86-42 84-90-52 0-86 38-84 90z" fill="#3A7A55" />
        <path d="M160 250c-50-6-80-40-78-86 50 0 80 36 78 86z" fill="#6AA680" />
        <path d="M160 300c40-6 66-32 66-68-42 0-68 30-66 68z" fill="#2F6B47" />
      </g>
      <g stroke="#F7F5EE" strokeOpacity=".18">
        <path d="M0 60h420M0 120h420M0 180h420M0 240h420M0 300h420M0 360h420" />
      </g>
    </svg>
  );
}
