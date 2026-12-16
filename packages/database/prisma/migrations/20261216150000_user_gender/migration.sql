-- Personagem do painel de ponto (atendente e entregador).
CREATE TYPE "PersonGender" AS ENUM ('FEMALE', 'MALE');

ALTER TABLE "User" ADD COLUMN "gender" "PersonGender";
