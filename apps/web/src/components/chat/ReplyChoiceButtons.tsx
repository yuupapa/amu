export function ReplyChoiceButtons({
  options,
  onSend,
  onCustom,
}: {
  options: readonly string[];
  onSend: (choice: string) => void;
  onCustom: () => void;
}) {
  return (
    <div role="group" aria-label="次の選択肢" className="my-2 flex min-w-0 flex-col gap-1.5">
      {options.map((option, i) => (
        <button
          type="button"
          key={option}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-left text-sm wrap-anywhere hover:bg-muted focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-primary"
          onClick={i === options.length - 1 ? onCustom : () => onSend(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
