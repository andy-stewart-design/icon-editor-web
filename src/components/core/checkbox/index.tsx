import type { ComponentProps } from "react";
import s from "./styles.module.css";

type BaseProps = ComponentProps<"input">;
interface Props extends BaseProps {
  label: string;
}

export default function Checkbox({ label, ...props }: Props) {
  return (
    <label className={s.checkbox}>
      <span>{label}</span>
      <input {...props} type="checkbox" />
    </label>
  );
}
