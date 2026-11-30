import { useEffect, useState } from "preact/hooks";
import { getFx, onFxChange, setFx, type FxSettings } from "../fx/settings";

/** Current effect preferences, updated live (also when changed in another frame). */
export function useFx(): [FxSettings, (patch: Partial<FxSettings>) => void] {
  const [fx, setState] = useState(getFx);
  useEffect(() => onFxChange(setState), []);
  return [fx, (patch) => setState(setFx(patch))];
}
