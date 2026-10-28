import type { SVGProps } from "react";

function Icon({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export const ReceiptIcon = () => (
  <Icon>
    <path d="M6 3h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 20z" />
    <path d="M9 8h6M9 11.5h6M9 15h3.5" />
  </Icon>
);

export const DailyIcon = () => (
  <Icon>
    <path d="M3 16h4l3-8 4 12 3-8h4" />
  </Icon>
);
export const CategoryIcon = () => (
  <Icon>
    <rect x="4" y="4" width="6" height="6" rx="1" />
    <rect x="14" y="4" width="6" height="6" rx="1" />
    <rect x="4" y="14" width="6" height="6" rx="1" />
    <rect x="14" y="14" width="6" height="6" rx="1" />
  </Icon>
);
export const RepeatIcon = () => (
  <Icon>
    <path d="M20 7H7a4 4 0 0 0-4 4M17 3l4 4-4 4M4 17h13a4 4 0 0 0 4-4M7 13l-4 4 4 4" />
  </Icon>
);

export const TrendsIcon = () => (
  <Icon>
    <path d="M4 20h16" />
    <path d="M6.5 16v-4M10.5 16V7M14.5 16v-6M18.5 16V4.5" />
  </Icon>
);

export const MailIcon = () => (
  <Icon>
    <rect x="3.5" y="5.5" width="17" height="13" rx="1.5" />
    <path d="m4 7 8 6 8-6" />
  </Icon>
);

export const ChevronLeft = () => (
  <Icon>
    <path d="m14.5 6-6 6 6 6" />
  </Icon>
);

export const ChevronRight = () => (
  <Icon>
    <path d="m9.5 6 6 6-6 6" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon>
    <path d="m5.5 12.5 4 4 9-9.5" />
  </Icon>
);

export const TallyIcon = () => (
  <Icon width="16" height="16" strokeWidth="2">
    <path d="M4 6.5h10M4 12h15M4 17.5h7" />
    <path d="M12 4.5v4M16 10v4M14 15.5v4" strokeWidth="1.5" />
  </Icon>
);

export const BlocksIcon = () => (
  <Icon width="16" height="16" strokeWidth="1.75">
    <rect x="3.5" y="3.5" width="9" height="17" rx="1" />
    <rect x="15" y="3.5" width="5.5" height="9" rx="1" />
    <rect x="15" y="15" width="5.5" height="5.5" rx="1" />
  </Icon>
);

export const SettingsIcon = () => (
  <Icon>
    <path d="M4 7h16M4 17h16" />
    <circle cx="9" cy="7" r="3" fill="var(--paper)" />
    <circle cx="15" cy="17" r="3" fill="var(--paper)" />
  </Icon>
);
