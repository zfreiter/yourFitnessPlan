import { useEffect, useState } from "react";
import { TextInput, type TextInputProps } from "react-native";

type Props = TextInputProps & { unit: string };

// Keep the spelling of a weight (including "22." and "0.0") local to the
// input. Forms, draft snapshots and save handlers always get a complete value.
export function MetricInput({ unit, value, onChangeText, onBlur, ...props }: Props) {
  const [draft, setDraft] = useState<{ text: string; canonical: string }>();
  const weight = unit === "weight";
  const reps = unit === "reps";
  const matches = draft && (
    draft.canonical === value || (draft.canonical === "" && value === "0")
  );

  useEffect(() => {
    if (draft && !matches) setDraft(undefined);
  }, [draft, matches]);

  return (
    <TextInput
      {...props}
      selectTextOnFocus={props.selectTextOnFocus ?? (weight && value === "0")}
      keyboardType={weight ? "decimal-pad" : reps ? "number-pad" : props.keyboardType}
      value={weight && matches ? draft.text : value}
      onChangeText={text => {
        if (weight) {
          const normalized = text.replace(",", ".");
          if (!/^\d*\.?\d*$/.test(normalized)) return;
          const empty = normalized === "" || normalized === ".";
          if (!empty && !Number.isFinite(Number(normalized))) return;
          const canonical = empty ? "" : String(Number(normalized));
          setDraft({ text, canonical });
          onChangeText?.(canonical);
        } else {
          if (reps && (!/^\d*$/.test(text) || !Number.isSafeInteger(Number(text)))) return;
          onChangeText?.(text);
        }
      }}
      onBlur={event => {
        setDraft(undefined);
        onBlur?.(event);
      }}
    />
  );
}
