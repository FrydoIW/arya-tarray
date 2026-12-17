import { centsToDecimal, decimalStringToCents } from "../../../lib/money.js";
import { categoryLabel } from "../../member/data/member-donation.domain.js";
function amountCents(value) {
    return decimalStringToCents(typeof value === "string" ? value : value?.toString() ?? "0");
}
export function isRegistrationFollowUpIdentity(identity) {
    return identity.verificationStatus === "UNVERIFIED" && identity.memberId === null;
}
export function summarizeDashboardMemberDonations(groups, identities, eventCodes, childGroups = [], children = []) {
    const identityById = new Map(identities.map(identity => [identity.id, identity]));
    const eventById = new Map(eventCodes.map(event => [event.id, event]));
    const childById = new Map(children.map(child => [child.id, child]));
    const linkedIdentityIds = new Set();
    const unlinkedIdentityIds = new Set();
    const contributingMemberIds = new Set();
    const members = new Map();
    const categories = new Map();
    const childRowsByEvent = new Map();
    let linkedTransactionCount = 0;
    let linkedCents = 0n;
    let unlinkedTransactionCount = 0;
    let unlinkedCents = 0n;
    for (const group of childGroups) {
        if (!group.eventCodeChildId || !group.memberIdentityId)
            continue;
        const identity = identityById.get(group.memberIdentityId);
        const child = childById.get(group.eventCodeChildId);
        if (!identity || !child)
            continue;
        const member = identity.verificationStatus === "VERIFIED" ? identity.member : null;
        if (!member)
            continue;
        const byEvent = childRowsByEvent.get(child.eventCodeId) ?? new Map();
        const row = byEvent.get(child.id) ?? {
            childCode: child.childCode, childName: child.childName, memberIds: new Set(), transactionCount: 0, cents: 0n
        };
        row.memberIds.add(member.id);
        row.transactionCount += group._count._all;
        row.cents += amountCents(group._sum.originalAmount);
        byEvent.set(child.id, row);
        childRowsByEvent.set(child.eventCodeId, byEvent);
    }
    for (const group of groups) {
        if (!group.memberIdentityId)
            continue;
        const identity = identityById.get(group.memberIdentityId);
        if (!identity)
            continue;
        const cents = amountCents(group._sum.originalAmount);
        const member = identity.verificationStatus === "VERIFIED" ? identity.member : null;
        if (!member) {
            if (identity.verificationStatus === "UNVERIFIED" && identity.member === null) {
                unlinkedIdentityIds.add(identity.id);
                unlinkedTransactionCount += group._count._all;
                unlinkedCents += cents;
            }
            continue;
        }
        linkedIdentityIds.add(identity.id);
        contributingMemberIds.add(member.id);
        linkedTransactionCount += group._count._all;
        linkedCents += cents;
        const memberTotal = members.get(member.id) ?? {
            memberId: member.id, memberCode: member.memberCode, memberName: member.memberName,
            activeFlag: member.activeFlag, transactionCount: 0, cents: 0n
        };
        memberTotal.transactionCount += group._count._all;
        memberTotal.cents += cents;
        members.set(member.id, memberTotal);
        if (!group.eventCodeId)
            continue;
        const event = eventById.get(group.eventCodeId);
        if (!event)
            continue;
        const category = categoryLabel(event.category);
        const categoryTotal = categories.get(category) ?? {
            category, memberIds: new Set(), transactionCount: 0, cents: 0n, events: new Map()
        };
        categoryTotal.memberIds.add(member.id);
        categoryTotal.transactionCount += group._count._all;
        categoryTotal.cents += cents;
        const eventTotal = categoryTotal.events.get(event.id) ?? {
            eventCodeId: event.id, eventCode: event.code, eventName: event.eventName, category,
            memberIds: new Set(), transactionCount: 0, cents: 0n
        };
        eventTotal.memberIds.add(member.id);
        eventTotal.transactionCount += group._count._all;
        eventTotal.cents += cents;
        categoryTotal.events.set(event.id, eventTotal);
        categories.set(category, categoryTotal);
    }
    const compareAmountThenCode = (left, right) => left.cents === right.cents
        ? (left.memberCode ?? left.eventCode ?? "").localeCompare(right.memberCode ?? right.eventCode ?? "")
        : left.cents > right.cents ? -1 : 1;
    return {
        linkedTransactionCount,
        linkedIdentityCount: linkedIdentityIds.size,
        linkedAmount: centsToDecimal(linkedCents),
        contributingMemberCount: contributingMemberIds.size,
        unlinkedTransactionCount,
        unlinkedIdentityCount: unlinkedIdentityIds.size,
        unlinkedObservedAmount: centsToDecimal(unlinkedCents),
        topMembers: [...members.values()].sort(compareAmountThenCode).slice(0, 5)
            .map(({ cents, ...member }) => ({ ...member, amount: centsToDecimal(cents) })),
        eventGroups: [...categories.values()]
            .sort((left, right) => left.cents === right.cents ? left.category.localeCompare(right.category) : left.cents > right.cents ? -1 : 1)
            .map(category => ({
            category: category.category,
            memberCount: category.memberIds.size,
            transactionCount: category.transactionCount,
            amount: centsToDecimal(category.cents),
            events: [...category.events.values()].sort(compareAmountThenCode).map(({ cents, memberIds, ...event }) => ({
                ...event,
                memberCount: memberIds.size,
                amount: centsToDecimal(cents),
                children: [...(childRowsByEvent.get(event.eventCodeId)?.values() ?? [])]
                    .sort((left, right) => left.childCode.localeCompare(right.childCode))
                    .map(({ cents: childCents, memberIds: childMemberIds, ...child }) => ({
                    ...child,
                    memberCount: childMemberIds.size,
                    amount: centsToDecimal(childCents)
                }))
            }))
        }))
    };
}
