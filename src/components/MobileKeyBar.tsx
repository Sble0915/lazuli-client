import React from "react";

interface MobileKeyBarProps {
  ctrlActive: boolean;
  altActive: boolean;
  onToggleCtrl: () => void;
  onToggleAlt: () => void;
  onSendRaw: (seq: string) => void;
}

export const MobileKeyBar: React.FC<MobileKeyBarProps> = ({
  ctrlActive,
  altActive,
  onToggleCtrl,
  onToggleAlt,
  onSendRaw,
}) => {
  const keys: Array<{ label: string; action: () => void; active?: boolean }> = [
    { label: "Esc", action: () => onSendRaw("\x1b") },
    { label: "Tab", action: () => onSendRaw("\t") },
    { label: "Ctrl", action: onToggleCtrl, active: ctrlActive },
    { label: "Alt", action: onToggleAlt, active: altActive },
    { label: "↑", action: () => onSendRaw("\x1b[A") },
    { label: "↓", action: () => onSendRaw("\x1b[B") },
    { label: "←", action: () => onSendRaw("\x1b[D") },
    { label: "→", action: () => onSendRaw("\x1b[C") },
    { label: "Ctrl+C", action: () => onSendRaw("\x03") },
    { label: "/", action: () => onSendRaw("/") },
    { label: "-", action: () => onSendRaw("-") },
    { label: "~", action: () => onSendRaw("~") },
  ];

  return (
    <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-white/10 bg-[#11111b] px-2 py-1.5 select-none">
      {keys.map((k) => (
        <button
          key={k.label}
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            k.action();
          }}
          className={`shrink-0 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium active:scale-95 ${
            k.active
              ? "border-[#cba6f7] bg-[#cba6f7]/25 text-[#cba6f7]"
              : "border-white/10 bg-[#1e1e2e] text-[#cdd6f4] hover:border-white/25"
          }`}
        >
          {k.label}
        </button>
      ))}
    </div>
  );
};
