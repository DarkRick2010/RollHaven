import { useEffect, useRef, useState } from "preact/hooks";
import { rollTest, type RollInput } from "../dice/fate";
import { addRoll, clearRolls, HISTORY_LIMIT, listRolls, type RollRecord } from "../dice/history";
import { newId } from "../sheet/model";
import { MIN_SEND_INTERVAL_MS } from "../sync/roomSync";

export function useRolls() {
  const lastRollAt = useRef(-Infinity);
  const [rolls, setRolls] = useState<RollRecord[]>([]);
  const [last, setLast] = useState<RollRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listRolls().then(setRolls, (e) => setError(`Não foi possível abrir o histórico: ${String(e)}`));
  }, []);

  return {
    rolls, last, error,

    /** Returns the new record (to share with the room), or null if nothing was rolled. */
    roll(input: RollInput, characterName: string): RollRecord | null {
      setError(null);
      // Throttle BEFORE rolling, so a roll is never made and then left unshared.
      if (Date.now() - lastRollAt.current < MIN_SEND_INTERVAL_MS) {
        setError("Aguarde um instante entre rolagens.");
        return null;
      }
      let record: RollRecord;
      try {
        record = { ...rollTest(input), id: newId(), at: Date.now(), characterName };
      } catch (e) {
        setError(e instanceof RangeError ? e.message : `Erro inesperado: ${String(e)}`);
        return null;
      }
      lastRollAt.current = record.at;
      setLast(record);
      setRolls((prev) => [record, ...prev].slice(0, HISTORY_LIMIT));
      // The result is already on screen; a storage failure only affects history after reload.
      addRoll(record).catch((e) => setError(`A rolagem não foi salva no histórico: ${String(e)}`));
      return record;
    },

    async clear() {
      if (!confirm("Apagar o histórico de rolagens deste navegador?")) return;
      await clearRolls();
      setRolls([]);
    },
  };
}
