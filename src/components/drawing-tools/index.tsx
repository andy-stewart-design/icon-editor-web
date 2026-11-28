import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";

import IconCursor from "../core/icons/cursor";
import IconPenTool from "../core/icons/pen-tool";
import IconCircle from "../core/icons/circle";
import IconLine from "../core/icons/line";
import IconRectangle from "../core/icons/rectangle";
import { useEditor, useEditorStore } from "../../hooks/use-editor";

import type { FC } from "react";
import type { ActiveTool } from "../../core";
import type { IconProps } from "../core/icons/_internal";

import s from "./style.module.css";

const DRAW_TOOLS: readonly {
  tool: ActiveTool;
  label: string;
  key: string;
  icon: FC<IconProps>;
}[] = [
  { tool: "select", label: "Select", key: "V", icon: IconCursor },
  { tool: "pen", label: "Pen", key: "P", icon: IconPenTool },
  { tool: "line", label: "Line", key: "L", icon: IconLine },
  { tool: "rect", label: "Rect", key: "R", icon: IconRectangle },
  { tool: "ellipse", label: "Ellipse", key: "E", icon: IconCircle },
];

export default function DrawingTools() {
  const store = useEditorStore();
  const activeTool = useEditor((e) => e.ui.activeTool);

  return (
    <ToggleGroup
      aria-label="Text alignment"
      value={[activeTool]}
      className={s.group}
      onValueChange={([v]) => {
        if (v) store.setUi({ activeTool: v });
      }}
    >
      {DRAW_TOOLS.map(({ tool, label, key, icon: Icon }) => (
        <Toggle
          key={tool}
          aria-label={`${label} (${key})`}
          value={tool}
          className={s.toggle}
        >
          {/*<button
          key={tool}
          type="button"
          className={s.button}
          aria-pressed={activeTool === tool}
          aria-label={label}
          title={`${label} (${key})`}
          onClick={() => store.setUi({ activeTool: tool })}
        >
          <Icon size={16} />
        </button>*/}
          <Icon size={16} />
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
