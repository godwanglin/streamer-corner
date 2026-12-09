import { forwardRef } from "react";
import { LoaderCircle } from "lucide-react";

// The panel's one button. Only two things change between buttons:
//   variant  primary (the main action) | secondary (other actions) | ghost (quiet, no frame)
//            danger (delete, remove) | success (save, add) | link (looks like a link)
//   size     sm | md | lg
// icon / iconRight take a lucide icon; loading shows a spinner and blocks clicks.
// type defaults to "button"; pass type="submit" inside forms that submit with it.

const ICON = { sm: 15, md: 17, lg: 19 };

export const Button = forwardRef(function Button(
  { variant = "primary", size = "md", icon: Icon, iconRight: IconRight, loading = false, block = false, iconOnly = false, className = "", type = "button", disabled, children, ...rest },
  ref,
) {
  const cls = ["btn", `btn-${variant}`, `btn-${size}`, block && "btn-block", iconOnly && "btn-icon", loading && "is-loading", className].filter(Boolean).join(" ");
  const s = ICON[size] || ICON.md;
  return (
    <button ref={ref} type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <LoaderCircle size={s} className="spin" aria-hidden /> : Icon && <Icon size={s} aria-hidden />}
      {children}
      {IconRight && !loading && <IconRight size={s} aria-hidden />}
    </button>
  );
});

// A square button with only an icon; label is read out and shown as a tooltip.
export const IconButton = forwardRef(function IconButton({ icon: Icon, label, variant = "ghost", size = "md", className = "", ...rest }, ref) {
  return (
    <Button ref={ref} variant={variant} size={size} iconOnly aria-label={label} title={label} className={className} {...rest}>
      <Icon size={ICON[size] || ICON.md} aria-hidden />
    </Button>
  );
});

export default Button;
