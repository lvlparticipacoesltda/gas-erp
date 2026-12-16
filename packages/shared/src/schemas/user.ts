import { z } from 'zod';
import { USER_ROLES } from '../enums';
import { userPermissionsSchema } from '../permissions';

/** Aceita máscara; persiste só dígitos. Vazio/null → null (permite limpar no update). */
const optionalDigits = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const digits = String(value).replace(/\D/g, '');
  return digits || null;
}, z.string().min(1).max(20).optional().nullable());

/** Data YYYY-MM-DD opcional; vazio → null. */
const optionalDateOnly = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return value;
}, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable());

export const userHrFieldsSchema = z.object({
  cpf: optionalDigits,
  pis: optionalDigits,
  admittedAt: optionalDateOnly,
  jobTitle: z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return value;
  }, z.string().max(120).optional().nullable()),
  /** Personagem do painel de ponto. Vazio limpa o campo. */
  gender: z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return value;
  }, z.enum(['FEMALE', 'MALE']).optional().nullable()),
});

export const PERSON_GENDERS = ['FEMALE', 'MALE'] as const;
export type PersonGender = (typeof PERSON_GENDERS)[number];
export const PERSON_GENDER_LABELS: Record<PersonGender, string> = {
  FEMALE: 'Feminino',
  MALE: 'Masculino',
};

export const createUserSchema = z.object({
  email: z.string().email(),
  /** Em branco: a API gera uma senha aleatória e devolve em `generatedPassword`. */
  password: z.preprocess(
    (value) => (value === '' || value === null ? undefined : value),
    z.string().min(6).optional(),
  ),
  name: z.string().min(2),
  phone: z.string().optional(),
  role: z.enum(USER_ROLES),
  storeIds: z.array(z.string()).optional(),
  active: z.boolean().optional(),
  permissions: userPermissionsSchema,
  ...userHrFieldsSchema.shape,
});

export const updateUserSchema = z.object({
  email: z.string().email().optional(),
  password: z.string().min(6).optional(),
  name: z.string().min(2).optional(),
  phone: z.string().optional(),
  role: z.enum(USER_ROLES).optional(),
  storeIds: z.array(z.string()).optional(),
  active: z.boolean().optional(),
  permissions: userPermissionsSchema,
  ...userHrFieldsSchema.shape,
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;