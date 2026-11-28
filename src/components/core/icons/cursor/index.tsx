import { Path, Svg, type IconProps } from "../_internal";

export default function IconCursor(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M3 3L22 9L12 12L9 22L3 3Z" />
    </Svg>
  );
}
