#!/usr/bin/env node
/**
 * Link workbench accounts to company emails (login stays username + password).
 * The email is how a person is found in Lark (direct messages for @mentions)
 * and in the exec view. Run after the 20261221000000 migration.
 *
 *   node scripts/link-user-emails.mjs            # dry run: prints the plan
 *   node scripts/link-user-emails.mjs --apply    # writes it
 *
 * Idempotent. Accounts not listed here are left untouched (rock, long have
 * no email on purpose).
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const MAPPING = {
  admin: "tech@idea-max.com",
  angel: "support@idea-max.com",
  lyn: "design@idea-max.com",
  rob: "rob@idea-max.com",
  wesley: "info@idea-max.com",
};

const apply = process.argv.includes("--apply");
const prisma = new PrismaClient();

async function main() {
  for (const [username, email] of Object.entries(MAPPING)) {
    const user = await prisma.user.findUnique({
      where: { username },
      select: { id: true, email: true },
    });
    if (!user) {
      console.log(`skip ${username}: no such account`);
      continue;
    }
    if (user.email === email) {
      console.log(`ok   ${username} already ${email}`);
      continue;
    }
    console.log(`${apply ? "set " : "plan"} ${username}: ${user.email ?? "(none)"} -> ${email}`);
    if (apply) {
      await prisma.user.update({ where: { id: user.id }, data: { email } });
    }
  }
  if (!apply) console.log("Dry run only. Re-run with --apply to write.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
