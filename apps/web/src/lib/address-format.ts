const PHONE_PATTERN = /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}-?\d{7,8})(?!\d)/;
const SEPARATOR_PATTERN = /[\s\-－—–_/\\|,，、;；:：]+/;
const EDGE_SEPARATOR_PATTERN = /^(?:[\s\-－—–_/\\|,，、;；:：]+)|(?:[\s\-－—–_/\\|,，、;；:：]+)$/g;
const ADDRESS_HINT_PATTERN =
  /(省|自治区|市|区|县|旗|镇|乡|街|街道|路|大道|道|巷|村|组|号|楼|栋|座|单元|室|小区|花园|广场|公寓|园区)/;
const FIELD_LABEL_PATTERN =
  /^(?:收件人|收货人|联系人|姓名|名字|手机|手机号码|电话|联系电话|联系方式|所在地区|地区|省市区|详细地址|地址)$/;

const splitParts = (value: string) =>
  value
    .split(SEPARATOR_PATTERN)
    .map((part) => part.trim())
    .filter(Boolean);

const stripEdgeSeparators = (value: string) =>
  value.replace(EDGE_SEPARATOR_PATTERN, '').trim();

const looksLikePhone = (value: string) => PHONE_PATTERN.test(value);

const looksLikeAddress = (value: string) =>
  value.length >= 6 && ADDRESS_HINT_PATTERN.test(value);

const looksLikeReceiver = (value: string) => {
  if (value.length < 1 || value.length > 24) return false;
  if (looksLikePhone(value) || /^\d+$/.test(value)) return false;
  if (looksLikeAddress(value)) return false;
  if (FIELD_LABEL_PATTERN.test(value)) return false;
  if (/(物流|快递|单号|收件|地址)/.test(value)) return false;
  return true;
};

const tailReceiver = (value: string) => {
  const parts = splitParts(value);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (looksLikeReceiver(parts[index])) return parts[index];
  }
  return '';
};

const headReceiver = (value: string) => {
  const parts = splitParts(value);
  return parts.length && looksLikeReceiver(parts[0]) ? parts[0] : '';
};

const isFieldLabel = (value: string) => FIELD_LABEL_PATTERN.test(value);

export function normalizePurchaseAddress(value: string | null | undefined) {
  const raw = value?.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return '';

  const phoneMatch = raw.match(PHONE_PATTERN);
  if (phoneMatch) {
    const phone = phoneMatch[0];
    const before = stripEdgeSeparators(raw.slice(0, phoneMatch.index ?? 0));
    const after = stripEdgeSeparators(raw.slice((phoneMatch.index ?? 0) + phone.length));

    const beforeParts = splitParts(before);
    const afterParts = splitParts(after);
    const receiverFromBefore = tailReceiver(before);
    const receiverFromAfter = receiverFromBefore ? '' : headReceiver(after);
    const receiver = receiverFromBefore || receiverFromAfter;
    let addressParts: string[] = [...beforeParts, ...afterParts];
    if (receiverFromBefore) {
      addressParts = addressParts.filter(
        (part) => part !== receiverFromBefore && !isFieldLabel(part),
      );
    } else if (receiverFromAfter) {
      addressParts = addressParts.filter(
        (part, index) =>
          !(part === receiverFromAfter && index === beforeParts.length) &&
          !isFieldLabel(part),
      );
    }
    addressParts = addressParts.filter((part) => !isFieldLabel(part));
    const address = addressParts.join('');

    const normalizedPhone = phone.replace(/\s+/g, '');
    if (receiver && address) return `${receiver}-${normalizedPhone}-${address}`;
    if (receiver) return `${receiver}-${normalizedPhone}`;
    if (address) return `${normalizedPhone}-${address}`;
    return normalizedPhone;
  }

  const parts = splitParts(raw);
  if (parts.length <= 1) return raw;

  const receiverCandidates = parts.filter((part) => looksLikeReceiver(part));
  const receiver = receiverCandidates.sort((left, right) => left.length - right.length)[0] ?? '';
  if (!receiver) return raw;

  const receiverIndex = parts.findIndex((part) => part === receiver);
  const addressParts = parts.filter(
    (_, index) => index !== receiverIndex && !isFieldLabel(parts[index]),
  );
  const address = addressParts.join('');
  return address ? `${receiver}-${address}` : receiver;
}
