/** Shared presentation only. The caller owns any registration behavior. */
export function GuestInput({ placeholder, ...props }: React.ComponentProps<"input">) {
  return <input {...props} className={props.className ?? "mt-2 min-h-13 w-full rounded-xl border border-line bg-room px-4 text-lg text-ink placeholder:text-muted/70 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/40"} placeholder={placeholder} />;
}
