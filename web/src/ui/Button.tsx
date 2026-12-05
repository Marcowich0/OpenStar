// The Bubble Pop button: a full-radius pill with a solid ledge in its own
// darker colour. React Aria does the behaviour; a disabled button stays
// focusable and pressable on purpose, so that a press can shake it (±12 px,
// about 0.3 s) instead of doing nothing (v1 spec #55: "a press on a disabled
// control shakes it"). On the Stage a press sounds `select` and a shake
// `refuse` (`uiCue.ts`); on a Phone nothing sounds.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";

import { CUES_ITSELF, useUiCue } from "./uiCue";

export type ButtonFill = "white" | "cream" | "green" | "red" | "ink";

const FILL_CLASSES: Record<ButtonFill, string> = {
  white: "bg-surface text-ink shadow-ledge",
  /** On a white card: a list row's actions on the Stage. */
  cream: "bg-cream text-ink shadow-ledge-sm",
  green: "bg-green text-white shadow-ledge-green",
  red: "bg-red text-white shadow-ledge-red",
  ink: "bg-ink-fill text-white shadow-ledge-ink",
};

const SIZE_CLASSES = {
  /** About 76 px tall in the reference frame. */
  medium: "min-h-19 px-10 text-3xl font-semibold",
  /** About 104 px tall with 48 px text: Start, Sing now. */
  big: "min-h-26 px-20 text-5xl font-bold",
  /** 48 px tall: an action among a list row's others (the Admin area's Songs). */
  small: "min-h-12 px-5 text-xl font-semibold",
  /** A 64 px circle around an icon: a list row's actions on the Stage. */
  icon: "size-16 shrink-0 text-2xl",
} as const;

export type ButtonSize = keyof typeof SIZE_CLASSES;

export interface ButtonProps {
  children: ReactNode;
  fill?: ButtonFill;
  size?: ButtonSize;
  /**
   * The breathing Sing / Start button. A disabled button never breathes,
   * and none does when the browser asks for reduced motion.
   */
  breathing?: boolean;
  /** Greyed and shaking when pressed; `onPress` is not called. */
  isDisabled?: boolean;
  onPress?: () => void;
  /** A press while disabled, after the shake starts (to show the way out). */
  onDisabledPress?: () => void;
  /** Layout utilities from the caller (position, width). */
  className?: string;
  /** Names the button when its content is only an icon. */
  "aria-label"?: string;
}

export function Button({
  children,
  fill = "white",
  size = "medium",
  breathing = false,
  isDisabled = false,
  onPress,
  onDisabledPress,
  className = "",
  "aria-label": ariaLabel,
}: ButtonProps) {
  const [shaking, setShaking] = useState(false);
  const cue = useUiCue();
  const ref = useRef<HTMLButtonElement>(null);
  // React Aria's Button does not forward animation events.
  useEffect(() => {
    const button = ref.current;
    if (!shaking || !button) return;
    const stop = () => {
      setShaking(false);
    };
    button.addEventListener("animationend", stop);
    return () => {
      button.removeEventListener("animationend", stop);
    };
  }, [shaking]);
  const classes = [
    "inline-flex items-center justify-center gap-3 rounded-full font-sans outline-none",
    // The press squash (#260): to the press scale and springing back.
    "transition-transform duration-(--motion-press) data-pressed:scale-(--motion-press-scale)",
    "data-focus-visible:outline-6 data-focus-visible:outline-yellow",
    FILL_CLASSES[fill],
    SIZE_CLASSES[size],
    isDisabled
      ? "cursor-not-allowed opacity-45 grayscale-60"
      : "cursor-pointer",
    breathing && !isDisabled ? "motion-safe:animate-breathe" : "",
    "data-shaking:animate-shake",
    className,
  ];
  return (
    <AriaButton
      {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
      aria-disabled={isDisabled}
      data-shaking={shaking || undefined}
      {...CUES_ITSELF}
      ref={ref}
      onPress={() => {
        cue?.(isDisabled ? "refuse" : "select");
        if (isDisabled) {
          setShaking(true);
          onDisabledPress?.();
        } else onPress?.();
      }}
      className={classes.filter(Boolean).join(" ")}
    >
      {children}
    </AriaButton>
  );
}
