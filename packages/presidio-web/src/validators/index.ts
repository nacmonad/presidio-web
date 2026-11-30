/**
 * Stage 2: checksum and structural validation.
 *
 * Each entry mirrors one recognizer's `validate_result` / `invalidate_result`. The
 * return is tri-state and the middle case carries real weight -- `null` is the most
 * common outcome across the corpus (1,211 of 2,175), and returning `false` in its place
 * silently deletes a finding rather than merely mis-scoring it.
 *
 * `config` is passed because class name is not identity: DeVatIdRecognizer answers
 * differently for the same input depending on `strict_checksum`.
 */

import { luhn, allSameDigit } from '../checksums.js';
import { sanitizeValue, type ValidationResult } from '../types.js';
import { validateIban } from '../recognizers/iban.js';
import * as au from './au.js';
import * as de from './de.js';
import * as eu from './eu.js';
import * as misc from './misc.js';
import * as tuu from './tr-uk-us.js';
import * as za from './za.js';
import * as asia from './asia.js';
import { validateCrypto } from './crypto.js';
import { validateInVehicleRegistration } from './in-vehicle.js';
import { invalidateIp } from './ip.js';
import { verhoeff, isPalindrome } from '../checksums.js';

export type Validator = (text: string, config: Record<string, unknown>) => ValidationResult;

export interface RecognizerValidators {
  validate?: Validator;
  invalidate?: Validator;
}

const onlyDigits = (text: string): string => text.replace(/\D/g, '');

/** Presidio's default for both hooks: no opinion, keep the pattern's base score. */
export const NO_OPINION: Validator = () => null;

export const validators: Record<string, RecognizerValidators> = {
  IbanRecognizer: { validate: validateIban },

  AbaRoutingRecognizer: {
    validate: (text, config) => {
      const pairs = (config.replacement_pairs as [string, string][]) ?? [['-', '']];
      const v = sanitizeValue(text, pairs);
      const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1];
      let total = 0;
      for (let i = 0; i < 9; i++) total += Number(v[i]) * weights[i];
      return total % 10 === 0;
    },
  },

  AuAbnRecognizer: { validate: au.validateAuAbn },
  AuAcnRecognizer: { validate: au.validateAuAcn },
  AuMedicareRecognizer: { validate: au.validateAuMedicare },
  AuTfnRecognizer: { validate: au.validateAuTfn },

  DeBsnrRecognizer: { validate: de.validateDeBsnr },
  DeHealthInsuranceRecognizer: { validate: de.validateDeHealthInsurance },
  DeIdCardRecognizer: { validate: de.validateDeIdCard },
  DeLanrRecognizer: { validate: de.validateDeLanr },
  DePassportRecognizer: { validate: de.validateDePassport },
  DeSocialSecurityRecognizer: { validate: de.validateDeSocialSecurity },
  DeTaxIdRecognizer: { validate: de.validateDeTaxId },
  DeVatIdRecognizer: { validate: de.validateDeVatId },

  EsNieRecognizer: { validate: eu.validateEsNie },
  EsNifRecognizer: { validate: eu.validateEsNif },
  FiPersonalIdentityCodeRecognizer: { validate: eu.validateFiPersonalIdentityCode },
  ItFiscalCodeRecognizer: { validate: eu.validateItFiscalCode },
  ItVatCodeRecognizer: { validate: eu.validateItVatCode },
  NhsRecognizer: { validate: eu.validateNhs },

  PhTinRecognizer: { invalidate: (t, c) => !misc.isValidPhTin(t, c) },
  PlPeselRecognizer: { validate: misc.validatePlPesel },
  SePersonnummerRecognizer: { validate: misc.validateSePersonnummer },
  SeOrganisationsnummerRecognizer: { validate: misc.validateSeOrganisationsnummer },
  ThTninRecognizer: { validate: misc.validateThTnin },

  TrNationalIdRecognizer: { validate: tuu.validateTrNationalId },
  TrLicensePlateRecognizer: { validate: tuu.validateTrLicensePlate },
  UkDrivingLicenceRecognizer: { validate: tuu.validateUkDrivingLicence },
  UkVehicleRegistrationRecognizer: { validate: tuu.validateUkVehicleRegistration },
  UsNpiRecognizer: { validate: tuu.validateUsNpi, invalidate: tuu.invalidateUsNpi },
  MedicalLicenseRecognizer: { validate: tuu.validateMedicalLicense },

  ZaIdNumberRecognizer: { validate: za.validateZaIdNumber },
  ZaTrafficRegisterNumberRecognizer: { validate: za.validateZaTrafficRegisterNumber },
  ZaLicensePlateRecognizer: { validate: za.validateZaLicensePlate },
  ZaDriverLicenseRecognizer: { validate: za.validateZaDriverLicense },
  ZaPassportRecognizer: { validate: za.validateZaPassport },
  ZaIncomeTaxNumberRecognizer: { validate: za.validateZaIncomeTaxNumber },
  ZaVatNumberRecognizer: { validate: za.validateZaVatNumber },
  ZaCompanyRegistrationRecognizer: { validate: asia.validateZaCompanyRegistration },

  InGstinRecognizer: { validate: asia.validateInGstin },
  KrBrnRecognizer: { validate: asia.validateKrBrn },
  KrRrnRecognizer: { validate: asia.validateKrRrn },
  KrFrnRecognizer: { validate: asia.validateKrFrn },
  KrDriverLicenseRecognizer: { validate: asia.validateKrDriverLicense },
  SgUenRecognizer: { validate: asia.validateSgUen },

  CryptoRecognizer: { validate: (t) => validateCrypto(t) },
  IpRecognizer: { invalidate: invalidateIp },
  InVehicleRegistrationRecognizer: { validate: validateInVehicleRegistration },

  NgNinRecognizer: {
    validate: (text) => text.length === 11 && /^\d+$/.test(text) && verhoeff(text),
  },

  InAadhaarRecognizer: {
    validate: (text, config) => {
      const pairs = (config.replacement_pairs as [string, string][]) ?? [['-', ''], [' ', ''], [':', '']];
      const v = sanitizeValue(text, pairs);
      return (
        v.length === 12 && /^\d+$/.test(v) && Number(v[0]) >= 2 && verhoeff(v) && !isPalindrome(v)
      );
    },
  },

  CreditCardRecognizer: {
    validate: (text, config) => {
      const pairs = (config.replacement_pairs as [string, string][]) ?? [
        ['-', ''],
        [' ', ''],
      ];
      return luhn(sanitizeValue(text, pairs));
    },
  },

  CaSinRecognizer: {
    invalidate: (text) => !luhn(onlyDigits(text)),
  },

  UsSsnRecognizer: {
    invalidate: (text) => {
      // Mismatched delimiters, e.g. "078-05 1120".
      const delimiters = new Set([...text].filter((c) => c === '.' || c === '-' || c === ' '));
      if (delimiters.size > 1) return true;

      const digits = onlyDigits(text);
      if (allSameDigit(digits)) return true;
      // Neither the group nor the serial may be all zeros.
      if (digits.slice(3, 5) === '00' || digits.slice(5) === '0000') return true;
      // Area numbers the SSA has never issued.
      if (['000', '666'].includes(digits.slice(0, 3))) return true;
      // Placeholder SSNs published in official examples.
      if (['123456789', '987654320', '078051120'].includes(digits)) return true;
      return false;
    },
  },

  MacAddressRecognizer: {
    invalidate: (text) => {
      const cleaned = text.replace(/[:\-.]/g, '');
      if (!/^[0-9A-Fa-f]{12}$/.test(cleaned)) return true;
      const upper = cleaned.toUpperCase();
      // Broadcast and all-zero are sentinels, not identifiers.
      return upper === 'FFFFFFFFFFFF' || upper === '000000000000';
    },
  },

  UuidRecognizer: {
    invalidate: (text, config) => {
      const nil = (config.NIL_UUID as string) ?? '00000000-0000-0000-0000-000000000000';
      if (text.toLowerCase() === nil) return true;

      const groups = text.split('-');
      if (groups.length !== 5 || groups.some((g) => !g)) return true;

      const versions = (config.VALID_VERSIONS as string[]) ?? ['1', '2', '3', '4', '5', '6', '7', '8'];
      if (!versions.includes(groups[2][0].toLowerCase())) return true;

      const variants = (config.VALID_VARIANT_PREFIXES as string[]) ?? ['8', '9', 'a', 'b'];
      return !variants.includes(groups[3][0].toLowerCase());
    },
  },
};

/**
 * Look up a recognizer's hooks. Absent entries fall back to Presidio's
 * base-class behaviour (`null`), which is correct only for recognizers that never override.
 */
export function validatorsFor(recognizer: string): RecognizerValidators {
  return validators[recognizer] ?? {};
}
