import type { JSX } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Modal,
  Linking,
  StyleSheet,
  StatusBar,
  ActivityIndicator,
} from 'react-native';
import { MaterialDesignIcons } from '@react-native-vector-icons/material-design-icons/static';
import { Colors, FontSize, Spacing, Radius } from '../../../constants/theme';
import { useHome, type SosServiceCode } from './useHome';
import { useUnreadBadge } from '../../shared/Notifications/useUnreadBadge';

const SOS_UNITS: { code: SosServiceCode; label: string; icon: 'ambulance' | 'bandage' | 'stethoscope' }[] = [
  { code: 'AMBULANCE', label: 'Ambulance', icon: 'ambulance' },
  { code: 'NURSING', label: 'Nurse SOS', icon: 'bandage' },
  { code: 'VISITING_DOCTOR', label: 'Doctor SOS', icon: 'stethoscope' },
];

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-PK', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function Home(): JSX.Element {
  const {
    firstName, greeting, nextBooking, loading,
    services, servicesLoading, goToBooking, goToNewBooking, goToNotifications,
    sosUnit, setSosUnit, sosNotes, setSosNotes, sosLoading, sosResult, dismissSosResult, triggerEmergencySos,
  } = useHome();
  const unreadCount = useUnreadBadge();

  return (
    <View style={styles.root}>
      <StatusBar backgroundColor={Colors.primary} barStyle="light-content" />

      {/* ── Header ── */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.avatar}>
            <MaterialDesignIcons name="account" size={22} color={Colors.primary} />
          </View>
          <View>
            <Text style={styles.greetingText}>{greeting}</Text>
            <Text style={styles.greetingName}>{firstName}</Text>
          </View>
        </View>
        <TouchableOpacity style={styles.notifBtn} activeOpacity={0.7} onPress={goToNotifications}>
          <MaterialDesignIcons name="bell-outline" size={24} color={Colors.white} />
          {unreadCount > 0 && (
            <View style={styles.notifBadge}>
              <Text style={styles.notifBadgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
            </View>
          )}
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* ── 1-Click Emergency SOS Priority Dispatch Card ── */}
        <View style={styles.sosCard}>
          <View style={styles.sosBadgeRow}>
            <MaterialDesignIcons name="alarm-light" size={16} color="#FECDD3" />
            <Text style={styles.sosBadgeText}>1-CLICK EMERGENCY SOS DISPATCH</Text>
          </View>
          <Text style={styles.sosTitle}>Need Urgent Medical Help Now?</Text>
          <Text style={styles.sosSubtitle}>
            Automatically locates our nearest verified on-duty staff via GPS and sends an immediate priority SOS ping.
          </Text>

          {/* Unit selector chips */}
          <View style={styles.sosChipsRow}>
            {SOS_UNITS.map((u) => {
              const active = sosUnit === u.code;
              return (
                <TouchableOpacity
                  key={u.code}
                  style={[styles.sosChip, active && styles.sosChipActive]}
                  onPress={() => setSosUnit(u.code)}
                  activeOpacity={0.8}
                >
                  <MaterialDesignIcons
                    name={u.icon}
                    size={15}
                    color={active ? '#881337' : '#FFE4E6'}
                  />
                  <Text style={[styles.sosChipText, active && styles.sosChipTextActive]}>
                    {u.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <TextInput
            style={styles.sosInput}
            value={sosNotes}
            onChangeText={setSosNotes}
            placeholder="Optional: Brief emergency note (e.g. chest pain, high fever)..."
            placeholderTextColor="rgba(255,228,230,0.65)"
          />

          <TouchableOpacity
            style={[styles.sosTriggerBtn, sosLoading && { opacity: 0.7 }]}
            onPress={() => void triggerEmergencySos()}
            disabled={sosLoading}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Trigger 1-Click Emergency SOS Dispatch"
          >
            {sosLoading ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <MaterialDesignIcons name="alarm-light" size={20} color="#FFFFFF" />
            )}
            <Text style={styles.sosTriggerBtnText}>
              {sosLoading ? 'PINGING NEAREST STAFF...' : 'TRIGGER 1-CLICK SOS DISPATCH'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* ── Next Appointment ── */}
        <Text style={styles.sectionTitle}>Next Appointment</Text>
        {loading ? (
          <View style={[styles.appointmentCard, { alignItems: 'center' }]}>
            <ActivityIndicator color={Colors.primary} />
          </View>
        ) : nextBooking ? (
          <View style={styles.appointmentCard}>
            <View style={styles.apptTop}>
              <View style={styles.apptServiceRow}>
                <MaterialDesignIcons name="medical-bag" size={16} color={Colors.primary} />
                <Text style={styles.apptServiceLabel}>{nextBooking.serviceType.name}</Text>
              </View>
              <View style={styles.confirmedBadge}>
                <Text style={styles.confirmedText}>{nextBooking.status}</Text>
              </View>
            </View>

            <Text style={styles.apptNurseName}>{nextBooking.package.name}</Text>

            <View style={styles.apptTimeRow}>
              <MaterialDesignIcons name="clock-outline" size={14} color={Colors.textMuted} />
              <Text style={styles.apptTime}>{formatWhen(nextBooking.requestedStartAt)}</Text>
            </View>

            <View style={styles.apptActions}>
              <TouchableOpacity style={styles.viewDetailsBtn} activeOpacity={0.8} onPress={() => goToBooking(nextBooking.id)}>
                <Text style={styles.viewDetailsTxt}>View Details</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <TouchableOpacity style={styles.emptyApptCard} activeOpacity={0.85} onPress={() => goToNewBooking()}>
            <MaterialDesignIcons name="calendar-plus" size={28} color={Colors.primary} />
            <Text style={styles.emptyApptTitle}>No upcoming appointments</Text>
            <Text style={styles.emptyApptHint}>Tap to book a home healthcare visit.</Text>
          </TouchableOpacity>
        )}

        {/* ── Our Services ── */}
        <View style={styles.serviceHeader}>
          <Text style={styles.sectionTitle}>Our Services</Text>
          <TouchableOpacity activeOpacity={0.7}>
            <Text style={styles.viewAll}>View All</Text>
          </TouchableOpacity>
        </View>

        {servicesLoading ? (
          <View style={styles.servicesLoadingBox}>
            <ActivityIndicator color={Colors.primary} />
          </View>
        ) : (
          <View style={styles.servicesGrid}>
            {services.map((s) => (
              <TouchableOpacity key={s.id} style={styles.serviceItem} activeOpacity={0.75} onPress={() => goToNewBooking(s.id)}>
                <View style={styles.serviceIconBg}>
                  <MaterialDesignIcons name={s.icon} size={26} color={Colors.primary} />
                </View>
                <Text style={styles.serviceLabel}>{s.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </ScrollView>

      {/* ── Emergency SOS Dispatch Confirmation Modal ── */}
      <Modal
        visible={Boolean(sosResult)}
        transparent
        animationType="slide"
        onRequestClose={dismissSosResult}
      >
        <View style={styles.sosModalBackdrop}>
          <View style={styles.sosModalBox}>
            <View style={styles.sosModalHeader}>
              <Text style={styles.sosModalTag}>🚨 PRIORITY SOS PING DISPATCHED</Text>
              <Text style={styles.sosModalTitle}>Emergency Response Activated</Text>
              {sosResult && (
                <Text style={styles.sosModalSub}>
                  Booking #{sosResult.booking.bookingNumber} • {sosResult.pingedStaffCount} nearby clinician(s) pinged
                </Text>
              )}
            </View>

            {sosResult?.dispatchedStaff ? (
              <View style={styles.sosStaffBox}>
                <Text style={styles.sosStaffMatchedLabel}>✓ NEAREST RESPONDER MATCHED</Text>
                <Text style={styles.sosStaffName}>{sosResult.dispatchedStaff.fullName}</Text>
                <Text style={styles.sosStaffCode}>Staff ID: {sosResult.dispatchedStaff.staffCode}</Text>

                <View style={styles.sosMetricsRow}>
                  <View style={styles.sosMetricPill}>
                    <Text style={styles.sosMetricLabel}>DISTANCE</Text>
                    <Text style={styles.sosMetricVal}>{sosResult.dispatchedStaff.distanceKm} km away</Text>
                  </View>
                  <View style={styles.sosMetricPill}>
                    <Text style={styles.sosMetricLabel}>PRIORITY ETA</Text>
                    <Text style={styles.sosMetricVal}>~{sosResult.dispatchedStaff.etaMinutes} mins</Text>
                  </View>
                </View>

                <TouchableOpacity
                  style={styles.sosCallBtn}
                  onPress={() => {
                    if (sosResult.dispatchedStaff?.phone) {
                      void Linking.openURL(`tel:${sosResult.dispatchedStaff.phone}`);
                    }
                  }}
                >
                  <MaterialDesignIcons name="phone" size={16} color="#FFFFFF" />
                  <Text style={styles.sosCallBtnText}>Call {sosResult.dispatchedStaff.fullName}</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            <View style={styles.sosModalActions}>
              <TouchableOpacity style={styles.sosCloseBtn} onPress={dismissSosResult}>
                <Text style={styles.sosCloseBtnText}>Close</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.sosTrackBtn}
                onPress={() => {
                  const id = sosResult?.booking.id;
                  dismissSosResult();
                  if (id) goToBooking(id);
                }}
              >
                <Text style={styles.sosTrackBtnText}>Track Live on Radar Map →</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Colors.neutralLight,
  },

  /* Header */
  header: {
    backgroundColor: Colors.primary,
    paddingTop: 48,
    paddingBottom: 20,
    paddingHorizontal: Spacing.xl,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: Colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  greetingText: {
    fontSize: FontSize.sm,
    color: 'rgba(255,255,255,0.75)',
    fontWeight: '400',
  },
  greetingName: {
    fontSize: FontSize.xl,
    color: Colors.white,
    fontWeight: '700',
    lineHeight: 26,
  },
  notifBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notifBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 8,
    backgroundColor: Colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: Colors.primary,
  },
  notifBadgeText: {
    fontSize: 9,
    fontWeight: '700',
    color: Colors.white,
  },

  /* Scroll */
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: Spacing.xl,
    paddingBottom: 32,
    gap: Spacing.sm,
  },

  /* Section title */
  sectionTitle: {
    fontSize: FontSize.lg,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginBottom: 4,
  },

  /* Appointment card */
  appointmentCard: {
    backgroundColor: Colors.white,
    borderRadius: Radius.lg,
    padding: Spacing.md,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    elevation: 3,
    gap: 10,
  },
  apptTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  apptServiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  apptServiceLabel: {
    fontSize: FontSize.sm,
    fontWeight: '600',
    color: Colors.primary,
  },
  confirmedBadge: {
    backgroundColor: Colors.primarySurface,
    borderRadius: Radius.full,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  confirmedText: {
    fontSize: FontSize.xs,
    fontWeight: '700',
    color: Colors.primary,
  },
  apptNurseName: {
    fontSize: FontSize.xl,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  apptTimeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  apptTime: {
    fontSize: FontSize.sm,
    color: Colors.textMuted,
  },
  emptyApptCard: {
    backgroundColor: Colors.white,
    borderRadius: Radius.lg,
    padding: Spacing.xl,
    alignItems: 'center',
    gap: 6,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    elevation: 3,
  },
  emptyApptTitle: {
    fontSize: FontSize.md,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginTop: 4,
  },
  emptyApptHint: {
    fontSize: FontSize.sm,
    color: Colors.textMuted,
    textAlign: 'center',
  },
  apptActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    marginTop: 2,
  },
  viewDetailsBtn: {
    flex: 1,
    height: 40,
    backgroundColor: Colors.primary,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewDetailsTxt: {
    fontSize: FontSize.sm,
    fontWeight: '700',
    color: Colors.white,
  },

  /* 1-Click Emergency SOS Card */
  sosCard: {
    backgroundColor: '#881337',
    borderRadius: Radius.lg,
    padding: Spacing.md,
    borderWidth: 1.5,
    borderColor: '#F43F5E',
    gap: 10,
    marginBottom: Spacing.xs,
    shadowColor: '#881337',
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 5,
  },
  sosBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sosBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FECDD3',
    letterSpacing: 0.7,
  },
  sosTitle: {
    fontSize: FontSize.lg,
    fontWeight: '800',
    color: Colors.white,
  },
  sosSubtitle: {
    fontSize: FontSize.xs,
    color: '#FFE4E6',
    lineHeight: 17,
  },
  sosChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  sosChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.md,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  sosChipActive: {
    backgroundColor: Colors.white,
    borderColor: Colors.white,
  },
  sosChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFE4E6',
  },
  sosChipTextActive: {
    color: '#881337',
  },
  sosInput: {
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: 'rgba(254,205,211,0.3)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: FontSize.xs,
    color: Colors.white,
  },
  sosTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#E11D48',
    borderRadius: Radius.md,
    paddingVertical: 12,
    borderWidth: 1.5,
    borderColor: Colors.white,
  },
  sosTriggerBtnText: {
    color: Colors.white,
    fontSize: FontSize.sm,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  sosModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.72)',
    justifyContent: 'center',
    padding: Spacing.lg,
  },
  sosModalBox: {
    backgroundColor: Colors.white,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  sosModalHeader: {
    backgroundColor: '#BE123C',
    padding: Spacing.md,
    gap: 4,
  },
  sosModalTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FECDD3',
  },
  sosModalTitle: {
    fontSize: FontSize.lg,
    fontWeight: '800',
    color: Colors.white,
  },
  sosModalSub: {
    fontSize: FontSize.xs,
    color: '#FFE4E6',
  },
  sosStaffBox: {
    margin: Spacing.md,
    padding: Spacing.md,
    backgroundColor: '#FFF1F2',
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: '#FECDD3',
    gap: 6,
  },
  sosStaffMatchedLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#BE123C',
  },
  sosStaffName: {
    fontSize: FontSize.md,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  sosStaffCode: {
    fontSize: FontSize.xs,
    color: Colors.textMuted,
  },
  sosMetricsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 6,
  },
  sosMetricPill: {
    flex: 1,
    backgroundColor: Colors.white,
    borderRadius: Radius.sm,
    padding: 8,
    borderWidth: 1,
    borderColor: '#FECDD3',
  },
  sosMetricLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: Colors.textMuted,
  },
  sosMetricVal: {
    fontSize: FontSize.sm,
    fontWeight: '800',
    color: '#9F1239',
    marginTop: 2,
  },
  sosCallBtn: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: Colors.success,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  sosCallBtnText: {
    color: Colors.white,
    fontSize: FontSize.xs,
    fontWeight: '800',
  },
  sosModalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    padding: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  sosCloseBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  sosCloseBtnText: {
    fontSize: FontSize.xs,
    fontWeight: '700',
    color: Colors.textMuted,
  },
  sosTrackBtn: {
    backgroundColor: '#E11D48',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  sosTrackBtnText: {
    fontSize: FontSize.xs,
    fontWeight: '800',
    color: Colors.white,
  },
  callBtn: {
    width: 40,
    height: 40,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Services */
  serviceHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: Spacing.sm,
  },
  viewAll: {
    fontSize: FontSize.sm,
    fontWeight: '600',
    color: Colors.primary,
  },
  servicesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  servicesLoadingBox: {
    flexDirection: 'row',
    justifyContent: 'center',
    paddingVertical: Spacing.lg,
  },
  serviceItem: {
    width: '30.5%',
    backgroundColor: Colors.white,
    borderRadius: Radius.md,
    paddingVertical: Spacing.md,
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  serviceIconBg: {
    width: 48,
    height: 48,
    borderRadius: Radius.md,
    backgroundColor: Colors.primarySurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serviceLabel: {
    fontSize: FontSize.xs,
    fontWeight: '600',
    color: Colors.textSecondary,
    textAlign: 'center',
  },
});
