import bcrypt from "bcryptjs";
import { z } from "zod";

export const newPasswordTextSchema = z
  .string()
  .refine((password) => !/[\s\u0085]/u.test(password), "La contraseña no puede contener espacios en blanco")
  .refine((password) => !bcrypt.truncates(password), "La contraseña es demasiado larga. Acortala si usás tildes o emojis");
