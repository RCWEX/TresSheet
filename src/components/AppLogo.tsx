import React, { useId } from "react";

interface AppLogoProps {
  className?: string;
}

export const AppLogo: React.FC<AppLogoProps> = ({ className = "w-5 h-5" }) => {
  const clipId = `grid-clip-${useId().replace(/:/g, "")}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <rect x="6" y="18" width="52" height="40" rx="3" />
        </clipPath>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="10" fill="#478CBF" />
      <g clipPath={`url(#${clipId})`}>
        <rect x="6" y="18" width="16" height="12" fill="#C6DFEF" />
        <rect x="24" y="18" width="16" height="12" fill="#C6DFEF" />
        <rect x="42" y="18" width="16" height="12" fill="#C6DFEF" />
        <rect x="6" y="32" width="16" height="12" fill="#181E27" />
        <rect x="24" y="32" width="16" height="12" fill="#C6DFEF" />
        <rect x="42" y="32" width="16" height="12" fill="#181E27" />
        <rect x="6" y="46" width="16" height="12" fill="#181E27" />
        <rect x="24" y="46" width="16" height="12" fill="#C6DFEF" />
        <rect x="42" y="46" width="16" height="12" fill="#181E27" />
      </g>
    </svg>
  );
};
