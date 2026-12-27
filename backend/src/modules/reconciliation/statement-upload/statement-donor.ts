import type { Prisma } from "@prisma/client";
import { normalizeIdentityName } from "../../member/member-identity/member-identity.utils.js";
import { validDonationSenderName } from "../sender-name.js";

export type DonorOption = { id: string; memberCode: string; memberName: string };
type Client = Pick<Prisma.TransactionClient, "member" | "memberIdentity">;

export async function matchStatementDonors(client: Client, names: Array<string | null>) {
  const usable = [...new Set(names.filter((name): name is string => Boolean(name && validDonationSenderName(name))))];
  const normalized = usable.map(normalizeIdentityName);
  if (!usable.length) return new Map<string, DonorOption[]>();
  const [members, identities] = await Promise.all([
    client.member.findMany({ where: { activeFlag: true, memberName: { in: usable } },
      select: { id: true, memberCode: true, memberName: true } }),
    client.memberIdentity.findMany({ where: { verificationStatus: "VERIFIED", normalizedName: { in: normalized },
      member: { is: { activeFlag: true } } },
      select: { normalizedName: true, member: { select: { id: true, memberCode: true, memberName: true } } } })
  ]);
  const matches = new Map<string, Map<string, DonorOption>>();
  for (const member of members) {
    const key = normalizeIdentityName(member.memberName);
    const group = matches.get(key) ?? new Map();
    group.set(member.id, member);
    matches.set(key, group);
  }
  for (const identity of identities) {
    if (!identity.member) continue;
    const group = matches.get(identity.normalizedName) ?? new Map();
    group.set(identity.member.id, identity.member);
    matches.set(identity.normalizedName, group);
  }
  return new Map([...matches].map(([key, group]) => [key, [...group.values()]]));
}

export function uniqueDonor(matches: Map<string, DonorOption[]>, name: string | null) {
  if (!name || !validDonationSenderName(name)) return null;
  const options = matches.get(normalizeIdentityName(name)) ?? [];
  return options.length === 1 ? options[0] : null;
}
