import { CircleX, Search } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/sibylline-cn";
import { CONTROL } from "@/lib/sibylline-control";

export interface SearchBoxProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly clearLabel: string;
  readonly withIcon?: boolean;
  readonly placeholder?: string;
  readonly autoComplete?: string;
  readonly inputClassName?: string;
}

/** Clearable search input inside a control box that refocuses itself when cleared. */
export function SearchBox({
  value,
  onChange,
  clearLabel,
  withIcon = false,
  placeholder,
  autoComplete,
  inputClassName,
}: SearchBoxProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div
      data-search-box=""
      className={cn(
        CONTROL,
        "flex h-11 items-center overflow-hidden p-0 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-focus",
      )}
    >
      {withIcon && <Search aria-hidden="true" className="ml-3 size-4 shrink-0 text-ink-3" />}
      <Input
        ref={inputRef}
        type="search"
        {...(autoComplete !== undefined ? { autoComplete } : {})}
        {...(placeholder !== undefined ? { placeholder } : {})}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className={cn(
          "h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-3 shadow-none outline-none focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden",
          inputClassName,
        )}
      />
      {value !== "" && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={clearLabel}
          className="h-full w-11 shrink-0 rounded-none border-0 shadow-none hover:bg-transparent hover:text-ink focus-visible:-outline-offset-2"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange("");
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <CircleX aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
