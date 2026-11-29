import { Path, Svg, type IconProps } from "../_internal";

export default function IconMenu(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M2 12 H 22 M2 6 H 22 M2 18 H 22" />
    </Svg>
  );
}
