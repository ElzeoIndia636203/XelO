import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { GlassLayer, type GlassMaterial } from './glass-layer';

export { GlassLayer, GlassSwap } from './glass-layer';
export type { GlassLayerProps, GlassMaterial, GlassOptics } from './glass-layer';

export interface GlassPillProps {
  children: ReactNode;
  material?: GlassMaterial;
  tint?: number;
  blur?: number;
  swell?: boolean;
  pull?: boolean;
  live?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * A Liquid Glass container powered by the bilalgursen/liquid-glass WebGL2 lens engine,
 * with automatic CSS backdrop-filter fallback when WebGL2 is unavailable.
 */
export function GlassPill({
  children,
  material = 'clear',
  tint,
  blur = 4,
  swell = false,
  pull = false,
  live = false,
  className = '',
  style,
}: GlassPillProps) {
  return (
    <div
      data-glass-host=""
      className={`lg-surface ${className}`.trim()}
      style={{ position: 'relative', ...style }}
    >
      <GlassLayer
        material={material}
        tint={tint}
        blur={blur}
        swell={swell}
        pull={pull}
        live={live}
      />
      <span className="lg-content">{children}</span>
    </div>
  );
}

export interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  material?: GlassMaterial;
  tint?: number;
  blur?: number;
  pull?: boolean;
  className?: string;
}

/**
 * Interactive Liquid Glass button with gel-spring hover/press/drag physics.
 */
export function GlassButton({
  children,
  material = 'clear',
  tint,
  blur = 2,
  pull = true,
  className = '',
  style,
  type = 'button',
  ...rest
}: GlassButtonProps) {
  return (
    <button
      type={type}
      data-glass-host=""
      className={`btn lg-btn ${className}`.trim()}
      style={{ position: 'relative', borderRadius: 999, ...style }}
      {...rest}
    >
      <GlassLayer material={material} tint={tint} blur={blur} pull={pull} />
      <span className="lg-content">{children}</span>
    </button>
  );
}
