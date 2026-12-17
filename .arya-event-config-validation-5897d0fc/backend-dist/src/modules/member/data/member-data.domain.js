export function deriveAge(birthDate, today) {
    if (!birthDate)
        return null;
    const value = birthDate instanceof Date ? birthDate.toISOString().slice(0, 10) : birthDate.slice(0, 10);
    const [birthYear, birthMonth, birthDay] = value.split("-").map(Number);
    const [year, month, day] = today.split("-").map(Number);
    let age = year - birthYear;
    if (month < birthMonth || (month === birthMonth && day < birthDay))
        age--;
    return Math.max(0, age);
}
export function mayAttachIdentity(identity) {
    return identity.memberId === null && identity.verificationStatus === "UNVERIFIED";
}
export function mayMoveIdentity(identity, sourceMemberId, destinationMemberId, destinationActive) {
    return destinationActive && sourceMemberId !== destinationMemberId && identity.memberId === sourceMemberId && identity.verificationStatus === "VERIFIED";
}
export function mayDetachIdentity(identity, sourceMemberId) {
    return identity.memberId === sourceMemberId && identity.verificationStatus === "VERIFIED";
}
export function verifiedIdentityData(memberId, userId, now) {
    return { memberId, verificationStatus: "VERIFIED", verifiedAt: now, verifiedById: userId, updatedById: userId };
}
export function detachedIdentityData(userId) {
    return { memberId: null, verificationStatus: "UNVERIFIED", verifiedAt: null, verifiedById: null, updatedById: userId };
}
