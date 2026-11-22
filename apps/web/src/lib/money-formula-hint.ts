import { reactive } from 'vue';

export interface MoneyFormulaHintState {
  id: number;
  labels: string[];
  formulaMode: boolean;
  insert: (label: string) => void;
}

let nextId = 0;

export const moneyFormulaHint = reactive<{ active: MoneyFormulaHintState | null }>({
  active: null,
});

export const createMoneyFormulaHintId = () => ++nextId;

export const setMoneyFormulaHint = (state: MoneyFormulaHintState) => {
  moneyFormulaHint.active = state;
};

export const updateMoneyFormulaHintMode = (id: number, formulaMode: boolean) => {
  if (moneyFormulaHint.active?.id === id) {
    moneyFormulaHint.active.formulaMode = formulaMode;
  }
};

export const clearMoneyFormulaHint = (id: number) => {
  if (moneyFormulaHint.active?.id === id) {
    moneyFormulaHint.active = null;
  }
};
