# Almirah

A self-hosted app a family uses to keep track of its health and wealth together, filled in mostly by automatic capture.

## Household

**Almirah**:
The shared household space a family's records live in. One self-hosted server holds one Almirah.
_Avoid_: Home, household, family, group, workspace

**Person**:
Anyone whose records an Almirah tracks: either a Member or a Dependent.
_Avoid_: User, profile, individual

**Member**:
A Person with a login to the Almirah.
_Avoid_: User, account, admin

**Dependent**:
A Person tracked in the Almirah who has no login, such as a child or an elderly parent.
_Avoid_: Child, guest, sub-profile

**Guardian**:
A Member responsible for a Dependent, who sees that Dependent's Private records.
_Avoid_: Parent, caretaker, manager

**Owner**:
The single Person, or the Almirah itself, a record belongs to. Almirah-owned records (a joint account, a family insurance policy) are never Private.
_Avoid_: Creator, author

**Private**:
A record visible only to its Owner (and, for a Dependent, their Guardians). Records are visible to every Member unless marked Private.
_Avoid_: Hidden, locked, secret

## Areas

**Area**:
A self-contained part of life the Almirah manages, such as Finance or Health.
_Avoid_: Module, vertical, domain, plugin
