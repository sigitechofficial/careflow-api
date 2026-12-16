import type { ScheduleAreaBranchLookup } from '../../location-management/service-user-branch.util';
import { resolveServiceUserBranch } from '../../location-management/service-user-branch.util';
import { keySafePresentation } from '../../service-user-addresses/key-safe.util';
import type { CarePlanListStatus } from '../../service-user-care-plans/care-plan-review-schedule';

type LookupLite = { id: string; name: string; code: string } | null;

type ServiceUserAssignmentSlice = {
  locationId: string | null;
  location: { id: string; name: string } | null;
};

type ServiceUserLocationSource = {
  locationId: string | null;
  location: { id: string; name: string } | null;
  assignments?: ServiceUserAssignmentSlice[];
};

function mapServiceUserLocation(
  user: ServiceUserLocationSource,
  scheduleAreaByLocation?: Map<string, ScheduleAreaBranchLookup>,
) {
  if (!scheduleAreaByLocation) {
    return user.location ? { id: user.location.id, name: user.location.name } : null;
  }
  const branch = resolveServiceUserBranch(user, scheduleAreaByLocation);
  if (!branch.locationId) return null;
  return {
    id: branch.locationId,
    name: branch.displayLabel || (branch.locationName ?? user.location?.name ?? ''),
    zoneName: branch.zoneName,
    branchName: branch.branchName,
    branchLayers: branch.branchLayers,
    displayLabel: branch.displayLabel,
  };
}

function mapLookup(l: { id: string; name: string; code: string } | null | undefined): LookupLite {
  if (!l) return null;
  return { id: l.id, name: l.name, code: l.code };
}

function mapRiskLevel(l: { id: string; name: string; code: string; color: string | null } | null | undefined) {
  if (!l) return null;
  return { id: l.id, name: l.name, code: l.code, color: l.color };
}

function mapEmployeeBrief(
  e:
    | ({
        id: string;
        personalDetail: { firstName: string; lastName: string } | null;
      } | null)
    | undefined,
) {
  if (!e) return null;
  return {
    id: e.id,
    firstName: e.personalDetail?.firstName ?? null,
    lastName: e.personalDetail?.lastName ?? null,
  };
}

export function mapServiceUserListRow(
  user: {
  id: string;
  serviceUserNumber: string | null;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  dateOfBirth: Date | null;
  isActive: boolean;
  archivedAt?: Date | null;
  recordReviewDueAt?: Date | null;
  serviceStartDate: Date | null;
  profilePhotoUrl: string | null;
  createdAt?: Date;
  createdById?: string | null;
  title: { id: string; name: string; code: string } | null;
  gender: { id: string; name: string; code: string } | null;
  status: { id: string; name: string; code: string } | null;
  careType: { id: string; name: string; code: string } | null;
  careLevel: string | null;
  fundingType: { id: string; name: string; code: string } | null;
  riskLevel: { id: string; name: string; code: string; color: string | null } | null;
  locationId: string | null;
  location: { id: string; name: string } | null;
  keyWorker: { id: string; personalDetail: { firstName: string; lastName: string } | null } | null;
  namedNurse: { id: string; personalDetail: { firstName: string; lastName: string } | null } | null;
  absences?: { id: string }[];
  flashMessages?: { id: string }[];
  assignments?: ServiceUserAssignmentSlice[];
},
  scheduleAreaByLocation?: Map<string, ScheduleAreaBranchLookup>,
  extras?: { carePlanListStatus?: CarePlanListStatus; createdByName?: string | null },
) {
  return {
    id: user.id,
    serviceUserNumber: user.serviceUserNumber,
    firstName: user.firstName,
    lastName: user.lastName,
    preferredName: user.preferredName,
    dateOfBirth: user.dateOfBirth,
    isActive: user.isActive,
    archivedAt: user.archivedAt ?? null,
    recordReviewDueAt: user.recordReviewDueAt ?? null,
    serviceStartDate: user.serviceStartDate,
    profilePhotoUrl: user.profilePhotoUrl,
    createdAt: user.createdAt ?? null,
    createdById: user.createdById ?? null,
    createdByName: extras?.createdByName ?? null,
    title: mapLookup(user.title),
    gender: mapLookup(user.gender),
    status: mapLookup(user.status),
    careType: mapLookup(user.careType),
    careLevel: (user.careLevel as 'STANDARD' | 'COMPLEX' | null) ?? null,
    fundingType: mapLookup(user.fundingType),
    riskLevel: mapRiskLevel(user.riskLevel),
    location: mapServiceUserLocation(user, scheduleAreaByLocation),
    keyWorker: mapEmployeeBrief(user.keyWorker),
    namedNurse: mapEmployeeBrief(user.namedNurse),
    hasActiveAbsence: (user.absences?.length ?? 0) > 0,
    hasActiveFlashMessage: (user.flashMessages?.length ?? 0) > 0,
    carePlanListStatus: extras?.carePlanListStatus ?? 'none',
  };
}

export function mapServiceUserDetail(
  user: {
  id: string;
  serviceUserNumber: string | null;
  residentId: string | null;
  residentGuid: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  preferredName: string | null;
  dateOfBirth: Date | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  nhsNumber: string | null;
  socialServicesRef: string | null;
  nationalInsuranceNumber: string | null;
  serviceStartDate: Date | null;
  serviceEndDate: Date | null;
  archivedAt?: Date | null;
  recordReviewDueAt?: Date | null;
  profilePhotoUrl: string | null;
  notes: string | null;
  defaultChargeCardId: string | null;
  defaultChargeCard: { id: string; name: string; code: string; status: string } | null;
  invoiceBillingFrequency: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  title: { id: string; name: string; code: string } | null;
  gender: { id: string; name: string; code: string } | null;
  maritalStatus: { id: string; name: string; code: string } | null;
  status: { id: string; name: string; code: string } | null;
  careType: { id: string; name: string; code: string } | null;
  careLevel: string | null;
  fundingType: { id: string; name: string; code: string } | null;
  currentFunding?: {
    fundingRouteId?: string | null;
    fundingType: { name: string } | null;
    funder?: { name: string } | null;
  } | null;
  riskLevel: { id: string; name: string; code: string; color: string | null } | null;
  locationId: string | null;
  location: { id: string; name: string } | null;
  serviceUserAreaId?: string | null;
  serviceUserArea?: {
    id: string;
    name: string;
    code: string;
    scheduleAreaId: string;
    postcodes: { postcode: string }[];
  } | null;
  keyWorker: { id: string; personalDetail: { firstName: string; lastName: string } | null } | null;
  namedNurse: { id: string; personalDetail: { firstName: string; lastName: string } | null } | null;
  address:
    | ({
        id: string;
        addressLine1: string | null;
        addressLine2: string | null;
        town: string | null;
        county: string | null;
        country: string | null;
        postcode: string | null;
        secondaryPostcode: string | null;
        latitude: unknown;
        longitude: unknown;
        accessInstructions: string | null;
        keySafeNumber: string | null;
        accessMethod?: string | null;
        keySafeLocation?: string | null;
      } | null)
    | undefined;
  contacts: Array<{
    id: string;
    firstName: string;
    lastName: string | null;
    phone: string | null;
    mobile: string | null;
    email: string | null;
    address: string | null;
    isPrimary: boolean;
    isEmergencyContact: boolean;
    canReceiveUpdates: boolean;
    notes: string | null;
    isProfessional: boolean;
    organisation: string | null;
    role: string | null;
    professionalReference: string | null;
    relationshipType: { id: string; name: string; code: string } | null;
  }>;
  references: Array<{
    id: string;
    referenceType: string;
    referenceValue: string;
    notes: string | null;
  }>;
  assignments: Array<{
    id: string;
    keyWorkerId: string | null;
    namedNurseId: string | null;
    locationId: string | null;
    startDate: Date | null;
    endDate: Date | null;
    notes: string | null;
    keyWorker: { id: string; personalDetail: { firstName: string; lastName: string } | null } | null;
    namedNurse: { id: string; personalDetail: { firstName: string; lastName: string } | null } | null;
    location: { id: string; name: string } | null;
  }>;
  photos: Array<{
    id: string;
    fileName: string;
    originalName: string;
    fileUrl: string;
    mimeType: string;
    isProfilePhoto: boolean;
    uploadedAt: Date;
  }>;
},
  scheduleAreaByLocation?: Map<string, ScheduleAreaBranchLookup>,
) {
  const assignment = user.assignments?.[0] ?? null;
  const profilePhoto = user.photos?.find((p) => p.isProfilePhoto) ?? null;
  const mappedLocation = mapServiceUserLocation(user, scheduleAreaByLocation);
  return {
    id: user.id,
    serviceUserNumber: user.serviceUserNumber,
    residentId: user.residentId,
    residentGuid: user.residentGuid,
    firstName: user.firstName,
    middleName: user.middleName,
    lastName: user.lastName,
    preferredName: user.preferredName,
    dateOfBirth: user.dateOfBirth,
    email: user.email,
    phone: user.phone,
    mobile: user.mobile,
    nhsNumber: user.nhsNumber,
    socialServicesRef: user.socialServicesRef,
    nationalInsuranceNumber: user.nationalInsuranceNumber,
    serviceStartDate: user.serviceStartDate,
    serviceEndDate: user.serviceEndDate,
    archivedAt: user.archivedAt ?? null,
    recordReviewDueAt: user.recordReviewDueAt ?? null,
    profilePhotoUrl: user.profilePhotoUrl,
    notes: user.notes,
    defaultChargeCardId: user.defaultChargeCardId,
    defaultChargeCard: user.defaultChargeCard,
    invoiceBillingFrequency: user.invoiceBillingFrequency,
    isActive: user.isActive,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    title: mapLookup(user.title),
    gender: mapLookup(user.gender),
    maritalStatus: mapLookup(user.maritalStatus),
    status: mapLookup(user.status),
    careType: mapLookup(user.careType),
    careLevel: (user.careLevel as 'STANDARD' | 'COMPLEX' | null) ?? null,
    fundingType: mapLookup(user.fundingType),
    /**
     * The broad billing type of the primary funding line (Funding tab). The funding route above is a more
     * detailed category from a different list, so the two are shown side by side, not copied.
     */
    billingFundingType: user.currentFunding?.fundingType?.name ?? null,
    /** True when the funding route comes from the main funding line (then it is changed on the Funding tab). */
    fundingRouteFromLine: Boolean(user.currentFunding?.fundingRouteId),
    /** Who pays: the funder on the main funding line (Funding tab). */
    currentFunderName: user.currentFunding?.funder?.name ?? null,
    riskLevel: mapRiskLevel(user.riskLevel),
    location: mappedLocation,
    serviceUserAreaId: user.serviceUserAreaId ?? null,
    serviceUserArea: user.serviceUserArea
      ? {
          id: user.serviceUserArea.id,
          name: user.serviceUserArea.name,
          code: user.serviceUserArea.code,
          scheduleAreaId: user.serviceUserArea.scheduleAreaId,
          postcodes: user.serviceUserArea.postcodes.map((p) => p.postcode),
        }
      : null,
    keyWorker: mapEmployeeBrief(user.keyWorker),
    namedNurse: mapEmployeeBrief(user.namedNurse),
    address: user.address
      ? {
          id: user.address.id,
          addressLine1: user.address.addressLine1,
          addressLine2: user.address.addressLine2,
          town: user.address.town,
          county: user.address.county,
          country: user.address.country,
          postcode: user.address.postcode,
          secondaryPostcode: user.address.secondaryPostcode,
          latitude: user.address.latitude,
          longitude: user.address.longitude,
          accessInstructions: user.address.accessInstructions,
          ...keySafePresentation(user.address.keySafeNumber),
          accessMethod: user.address.accessMethod ?? null,
          keySafeLocation: user.address.keySafeLocation ?? null,
        }
      : null,
    contacts: user.contacts.map((c) => ({
      id: c.id,
      firstName: c.firstName,
      lastName: c.lastName,
      phone: c.phone,
      mobile: c.mobile,
      email: c.email,
      address: c.address,
      isPrimary: c.isPrimary,
      isEmergencyContact: c.isEmergencyContact,
      canReceiveUpdates: c.canReceiveUpdates,
      notes: c.notes,
      isProfessional: c.isProfessional,
      organisation: c.organisation,
      role: c.role,
      professionalReference: c.professionalReference,
      relationshipType: mapLookup(c.relationshipType),
    })),
    references: user.references.map((r) => ({
      id: r.id,
      referenceType: r.referenceType,
      referenceValue: r.referenceValue,
      notes: r.notes,
    })),
    assignment: assignment
      ? {
          id: assignment.id,
          keyWorkerId: assignment.keyWorkerId,
          namedNurseId: assignment.namedNurseId,
          locationId: assignment.locationId,
          startDate: assignment.startDate,
          endDate: assignment.endDate,
          notes: assignment.notes,
          keyWorker: mapEmployeeBrief(assignment.keyWorker),
          namedNurse: mapEmployeeBrief(assignment.namedNurse),
          location: assignment.location ? { id: assignment.location.id, name: assignment.location.name } : null,
        }
      : null,
    profilePhoto: profilePhoto
      ? {
          id: profilePhoto.id,
          fileName: profilePhoto.fileName,
          originalName: profilePhoto.originalName,
          fileUrl: profilePhoto.fileUrl,
          mimeType: profilePhoto.mimeType,
          isProfilePhoto: profilePhoto.isProfilePhoto,
          uploadedAt: profilePhoto.uploadedAt,
        }
      : null,
    photos: (user.photos ?? []).map((p) => ({
      id: p.id,
      fileName: p.fileName,
      originalName: p.originalName,
      fileUrl: p.fileUrl,
      mimeType: p.mimeType,
      isProfilePhoto: p.isProfilePhoto,
      uploadedAt: p.uploadedAt,
    })),
  };
}
