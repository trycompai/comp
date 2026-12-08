import { randomUUID } from 'node:crypto';
import { db } from '@db';
import { RegisterDeviceDto } from './dto/register-device.dto';

interface MemberRef {
  id: string;
}

const created = <T>(device: T) => ({ device, created: true });
const reused = <T>(device: T) => ({ device, created: false });

function buildUpdateData(dto: RegisterDeviceDto) {
  return {
    name: dto.name,
    platform: dto.platform,
    osVersion: dto.osVersion,
    hardwareModel: dto.hardwareModel,
    agentVersion: dto.agentVersion,
    // The endpoint agent is the managing source once it registers a device.
    // When it adopts a row previously created by an integration import (matched
    // here by serial for the same member), re-stamp it as an agent device.
    // Otherwise the row stays source='integration', the People tab skips it
    // (it only rolls up agent devices) and a compliant device reads "Missing"
    // there while still showing in the Device tab.
    source: 'agent' as const,
  };
}

export async function registerWithSerial({
  member,
  dto,
}: {
  member: MemberRef;
  dto: RegisterDeviceDto;
}) {
  const existing = await db.device.findUnique({
    where: {
      serialNumber_organizationId: {
        serialNumber: dto.serialNumber!,
        organizationId: dto.organizationId,
      },
    },
    select: { id: true, memberId: true },
  });

  if (existing && existing.memberId !== member.id) {
    return handleFallbackSerial({ member, dto });
  }

  const updateData = buildUpdateData(dto);

  if (existing) {
    return reused(
      await db.device.update({
        where: { id: existing.id },
        data: { ...updateData, hostname: dto.hostname },
      }),
    );
  }

  // Adopt any prior serial-less registration for the same physical device
  // before creating a new row. The agent's serial extraction can return
  // undefined on a cold boot (e.g. macOS `system_profiler` cache not yet
  // built) and a real value on a subsequent boot — without this, the second
  // registration creates a duplicate while the first row stays orphaned and
  // never receives another check-in (frozen at its old compliance state).
  const orphan = await db.device.findFirst({
    where: {
      hostname: dto.hostname,
      memberId: member.id,
      organizationId: dto.organizationId,
      serialNumber: null,
    },
    select: { id: true },
  });

  if (orphan) {
    return reused(
      await db.device.update({
        where: { id: orphan.id },
        data: {
          ...updateData,
          hostname: dto.hostname,
          serialNumber: dto.serialNumber!,
        },
      }),
    );
  }

  return created(
    await db.device.create({
      data: {
        ...updateData,
        hostname: dto.hostname,
        serialNumber: dto.serialNumber!,
        memberId: member.id,
        organizationId: dto.organizationId,
      },
    }),
  );
}

async function handleFallbackSerial({
  member,
  dto,
}: {
  member: MemberRef;
  dto: RegisterDeviceDto;
}) {
  const fallback = await db.device.findFirst({
    where: {
      hostname: dto.hostname,
      memberId: member.id,
      organizationId: dto.organizationId,
      serialNumber: { startsWith: `fallback:${dto.serialNumber}:` },
    },
  });

  const updateData = buildUpdateData(dto);

  if (fallback) {
    return reused(
      await db.device.update({
        where: { id: fallback.id },
        data: updateData,
      }),
    );
  }

  const fallbackSerial = `fallback:${dto.serialNumber}:${randomUUID()}`;

  return created(
    await db.device.create({
      data: {
        ...updateData,
        hostname: dto.hostname,
        serialNumber: fallbackSerial,
        memberId: member.id,
        organizationId: dto.organizationId,
      },
    }),
  );
}

// Finding.deviceId cascades on delete, so a device that carries auditor
// findings is kept rather than destroying them.
export async function removeDeviceWithoutFindings({
  deviceId,
  organizationId,
}: {
  deviceId: string;
  organizationId: string;
}) {
  const findings = await db.finding.count({ where: { deviceId } });
  if (findings > 0) return;
  await db.device.deleteMany({ where: { id: deviceId, organizationId } });
}

export async function registerWithoutSerial({
  member,
  dto,
}: {
  member: MemberRef;
  dto: RegisterDeviceDto;
}) {
  const existing = await db.device.findFirst({
    where: {
      hostname: dto.hostname,
      memberId: member.id,
      organizationId: dto.organizationId,
      serialNumber: null,
    },
  });

  const updateData = buildUpdateData(dto);

  if (existing) {
    return reused(
      await db.device.update({
        where: { id: existing.id },
        data: updateData,
      }),
    );
  }

  return created(
    await db.device.create({
      data: {
        ...updateData,
        hostname: dto.hostname,
        serialNumber: null,
        memberId: member.id,
        organizationId: dto.organizationId,
      },
    }),
  );
}
