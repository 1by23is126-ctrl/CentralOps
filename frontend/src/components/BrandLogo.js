import React from 'react';
import { useTheme } from '../context/ThemeContext';

const PUBLIC_BASE = process.env.PUBLIC_URL || '';

const LOGO_ASSETS = {
  fullDark: `${PUBLIC_BASE}/assets/brand/centralops-logo.png`,
  fullLight: `${PUBLIC_BASE}/assets/brand/centralops-logo-light.png`,
  emblem: `${PUBLIC_BASE}/assets/brand/centralops-emblem.png`,
};

const SIZE_CLASSES = {
  full: {
    xs: 'h-7',
    sm: 'h-9',
    md: 'h-12',
    lg: 'h-16',
    xl: 'h-24',
  },
  emblem: {
    xs: 'h-6 w-6',
    sm: 'h-8 w-8',
    md: 'h-10 w-10',
    lg: 'h-12 w-12',
    xl: 'h-16 w-16',
  },
};

/**
 * Reusable CentralOps brand identity component.
 * Preserves original artwork proportions and adapts automatically between dark and light themes.
 */
const BrandLogo = ({
  variant = 'full',
  theme = 'auto',
  size = 'md',
  className = '',
  alt = 'CentralOps',
  testId,
}) => {
  const { isDark } = useTheme();
  const resolvedDark = theme === 'auto' ? isDark : theme === 'dark';

  const isEmblem = variant === 'emblem';
  const src = isEmblem
    ? LOGO_ASSETS.emblem
    : resolvedDark
      ? LOGO_ASSETS.fullDark
      : LOGO_ASSETS.fullLight;

  const sizeClass = SIZE_CLASSES[isEmblem ? 'emblem' : 'full'][size] || SIZE_CLASSES.full.md;
  const dimensionClass = isEmblem ? 'aspect-square' : 'w-auto aspect-[636/547]';

  return (
    <img
      src={src}
      alt={alt}
      width={isEmblem ? 256 : 636}
      height={isEmblem ? 256 : 547}
      draggable={false}
      data-testid={testId}
      className={`block max-w-full object-contain select-none flex-shrink-0 ${dimensionClass} ${sizeClass} ${className}`.trim()}
    />
  );
};

export default BrandLogo;
