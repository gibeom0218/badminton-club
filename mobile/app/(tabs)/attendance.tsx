import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AccountBadge } from '@/components/ui/AccountBadge';
import { MonthCalendar } from '@/components/ui/MonthCalendar';
import { StateView } from '@/components/ui/StateView';
import { colors, fonts, spacing } from '@/constants/theme';
import { useAuth } from '@/contexts/AuthContext';
import { api } from '@/lib/api';
import type {
  AuthUser,
  Match,
  Member,
  Session,
  SessionShuttlecock,
  SessionShuttlecockInput,
} from '@/types/api';

type DetailTab = 'attendance' | 'matches' | 'inventory';

const EA_PER_TUBE = 12;

function parseQtyText(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0) return NaN;
  return n;
}

function toPieces(tube: number, ea: number): number {
  return tube * EA_PER_TUBE + ea;
}

function fromPieces(total: number): { tube: number; ea: number } {
  return {
    tube: Math.floor(total / EA_PER_TUBE),
    ea: total % EA_PER_TUBE,
  };
}

function formatStock(tube: number, ea: number): string {
  return `${tube}통 ${ea}개`;
}

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;

/** YYYY-MM-DD → 로컬 Date (UTC 파싱으로 하루 밀리는 것 방지) */
function parseLocalDate(isoDate: string): Date | null {
  const raw = String(isoDate ?? '');
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const [y, m, d] = raw.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return null;
    const date = new Date(y, m - 1, d);
    if (Number.isNaN(date.getTime())) return null;
    return date;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function weekdayKo(isoDate: string): string | null {
  const date = parseLocalDate(isoDate);
  if (!date) return null;
  return WEEKDAY_KO[date.getDay()] ?? null;
}

function formatDisplayDate(isoDate: string): string {
  // API는 YYYY-MM-DD를 주지만, ISO datetime이 오면 로컬 날짜 기준으로 표시
  const date = parseLocalDate(isoDate);
  if (!date) return String(isoDate ?? '');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const weekday = WEEKDAY_KO[date.getDay()];
  return `${y}.${m}.${d} (${weekday})`;
}

/** 제목 + 요일 표시. 예: 정기 모임 (화) — 이미 요일이 있으면 그대로 */
function formatSessionTitle(title: string, isoDate: string): string {
  const base = title?.trim() || '정기 모임';
  if (/\([일월화수목금토]\)$/.test(base)) return base;
  const weekday = weekdayKo(isoDate);
  return weekday ? `${base} (${weekday})` : base;
}

/** 생성 모달 기본 제목. 예: 11월 21일 정기 모임 (토) */
function buildDefaultSessionTitle(isoDate: string): string {
  const date = parseLocalDate(isoDate);
  if (!date) return '정기 모임';
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const weekday = WEEKDAY_KO[date.getDay()];
  return `${month}월 ${day}일 정기 모임 (${weekday})`;
}

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
    return;
  }
  Alert.alert(title, message);
}

export default function AttendanceScreen() {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { user, isAdmin, logout } = useAuth();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [createVisible, setCreateVisible] = useState(false);
  const [title, setTitle] = useState(() => buildDefaultSessionTitle(todayIsoDate()));
  const [place, setPlace] = useState('일광초등학교');
  const [sessionDate, setSessionDate] = useState(todayIsoDate());
  const [memberSearch, setMemberSearch] = useState('');
  const [attendanceFilter, setAttendanceFilter] = useState<
    'all' | 'checked' | 'unchecked'
  >('all');
  const [detailTab, setDetailTab] = useState<DetailTab>('attendance');
  const [matchModalVisible, setMatchModalVisible] = useState(false);
  const [editingMatchId, setEditingMatchId] = useState<number | null>(null);
  const [teamA1, setTeamA1] = useState<number | null>(null);
  const [teamA2, setTeamA2] = useState<number | null>(null);
  const [teamB1, setTeamB1] = useState<number | null>(null);
  const [teamB2, setTeamB2] = useState<number | null>(null);
  const [scoreA, setScoreA] = useState('');
  const [scoreB, setScoreB] = useState('');
  const [pickingSlot, setPickingSlot] = useState<
    'a1' | 'a2' | 'b1' | 'b2' | null
  >(null);
  const [playerSearch, setPlayerSearch] = useState('');

  const slotLabels: Record<'a1' | 'a2' | 'b1' | 'b2', string> = {
    a1: 'A팀 선수 1',
    a2: 'A팀 선수 2',
    b1: 'B팀 선수 1',
    b2: 'B팀 선수 2',
  };

  const sessionsQuery = useQuery({
    queryKey: ['sessions'],
    queryFn: api.getSessions,
  });

  const sessionDetailQuery = useQuery({
    queryKey: ['sessions', selectedId],
    queryFn: () => api.getSession(selectedId!),
    enabled: selectedId != null,
  });

  const membersQuery = useQuery({
    queryKey: ['members'],
    queryFn: api.getMembers,
    enabled: selectedId != null,
  });

  const matchesQuery = useQuery({
    queryKey: ['sessions', selectedId, 'matches'],
    queryFn: () => api.getMatches(selectedId!),
    enabled: selectedId != null,
  });

  const shuttlecockQuery = useQuery({
    queryKey: ['sessions', selectedId, 'shuttlecock'],
    queryFn: () => api.getShuttlecock(selectedId!),
    enabled: selectedId != null,
  });

  const createMutation = useMutation({
    mutationFn: api.createSession,
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      setCreateVisible(false);
      setSelectedId(created.id);
      setMemberSearch('');
    },
    onError: (err: Error) => showAlert('모임 생성 실패', err.message),
  });

  const addAttendanceMutation = useMutation({
    mutationFn: ({
      sessionId,
      memberId,
    }: {
      sessionId: number;
      memberId: number;
    }) => api.addAttendance(sessionId, memberId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.invalidateQueries({ queryKey: ['members'] });
      if (selectedId != null) {
        queryClient.invalidateQueries({ queryKey: ['sessions', selectedId] });
      }
    },
    onError: (err: Error) => showAlert('출석 등록 실패', err.message),
  });

  const removeAttendanceMutation = useMutation({
    mutationFn: ({
      sessionId,
      memberId,
    }: {
      sessionId: number;
      memberId: number;
    }) => api.removeAttendance(sessionId, memberId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.invalidateQueries({ queryKey: ['members'] });
      if (selectedId != null) {
        queryClient.invalidateQueries({ queryKey: ['sessions', selectedId] });
      }
    },
    onError: (err: Error) => showAlert('출석 해제 실패', err.message),
  });

  const saveMatchMutation = useMutation({
    mutationFn: ({
      sessionId,
      matchId,
      payload,
    }: {
      sessionId: number;
      matchId: number | null;
      payload: Parameters<typeof api.createMatch>[1];
    }) =>
      matchId == null
        ? api.createMatch(sessionId, payload)
        : api.updateMatch(sessionId, matchId, payload),
    onSuccess: () => {
      if (selectedId != null) {
        queryClient.invalidateQueries({
          queryKey: ['sessions', selectedId, 'matches'],
        });
      }
      queryClient.invalidateQueries({ queryKey: ['members'] });
      closeMatchModal();
    },
    onError: (err: Error) =>
      showAlert(
        editingMatchId == null ? '경기 등록 실패' : '경기 수정 실패',
        err.message,
      ),
  });

  const deleteMatchMutation = useMutation({
    mutationFn: ({
      sessionId,
      matchId,
    }: {
      sessionId: number;
      matchId: number;
    }) => api.deleteMatch(sessionId, matchId),
    onSuccess: () => {
      if (selectedId != null) {
        queryClient.invalidateQueries({
          queryKey: ['sessions', selectedId, 'matches'],
        });
      }
      queryClient.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err: Error) => showAlert('경기 삭제 실패', err.message),
  });

  const saveShuttlecockMutation = useMutation({
    mutationFn: ({
      sessionId,
      payload,
    }: {
      sessionId: number;
      payload: SessionShuttlecockInput;
    }) => api.upsertShuttlecock(sessionId, payload),
    onSuccess: () => {
      if (selectedId != null) {
        queryClient.invalidateQueries({
          queryKey: ['sessions', selectedId, 'shuttlecock'],
        });
      }
      showAlert('저장 완료', '셔틀콕 재고를 저장했습니다.');
    },
    onError: (err: Error) => showAlert('재고 저장 실패', err.message),
  });

  const sessions = sessionsQuery.data ?? [];
  const selected = sessionDetailQuery.data ?? null;
  const members = membersQuery.data ?? [];
  const matches = matchesQuery.data ?? [];

  const attendedMembers = useMemo(() => {
    const ids = new Set(selected?.attended_member_ids ?? []);
    return members.filter((m) => ids.has(m.id));
  }, [members, selected?.attended_member_ids]);

  const attendanceList = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    const attendedIds = new Set(selected?.attended_member_ids ?? []);
    let filtered = q
      ? members.filter((m) => m.name.toLowerCase().includes(q))
      : members;
    if (attendanceFilter === 'checked') {
      filtered = filtered.filter((m) => attendedIds.has(m.id));
    } else if (attendanceFilter === 'unchecked') {
      filtered = filtered.filter((m) => !attendedIds.has(m.id));
    }
    return [...filtered].sort((a, b) => {
      const aOn = attendedIds.has(a.id) ? 0 : 1;
      const bOn = attendedIds.has(b.id) ? 0 : 1;
      if (aOn !== bOn) return aOn - bOn;
      return a.name.localeCompare(b.name, 'ko');
    });
  }, [
    members,
    memberSearch,
    selected?.attended_member_ids,
    attendanceFilter,
  ]);

  const pickerCandidates = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    const selectedIds = new Set(
      [teamA1, teamA2, teamB1, teamB2].filter((id): id is number => id != null),
    );
    const list = q
      ? attendedMembers.filter((m) => m.name.toLowerCase().includes(q))
      : attendedMembers;
    return [...list].sort((a, b) => {
      const aTaken = selectedIds.has(a.id) ? 1 : 0;
      const bTaken = selectedIds.has(b.id) ? 1 : 0;
      if (aTaken !== bTaken) return aTaken - bTaken;
      return a.name.localeCompare(b.name, 'ko');
    });
  }, [attendedMembers, playerSearch, teamA1, teamA2, teamB1, teamB2]);

  function openCreate() {
    const today = todayIsoDate();
    setSessionDate(today);
    setTitle(buildDefaultSessionTitle(today));
    setPlace('일광초등학교');
    setCreateVisible(true);
  }

  function onCreateDateChange(nextDate: string) {
    setSessionDate(nextDate);
    setTitle(buildDefaultSessionTitle(nextDate));
  }

  function submitCreate() {
    const date = sessionDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      showAlert('안내', '날짜는 YYYY-MM-DD 형식으로 입력하세요.');
      return;
    }
    createMutation.mutate({
      session_date: date,
      title: title.trim() || buildDefaultSessionTitle(date),
      place: place.trim() || null,
    });
  }

  function toggleAttendance(memberId: number) {
    if (!isAdmin) return;
    if (selectedId == null || !selected) return;
    const attended = selected.attended_member_ids ?? [];
    const exists = attended.includes(memberId);
    if (exists) {
      removeAttendanceMutation.mutate({ sessionId: selectedId, memberId });
    } else {
      addAttendanceMutation.mutate({ sessionId: selectedId, memberId });
    }
  }

  function openMatchModal() {
    setEditingMatchId(null);
    setTeamA1(null);
    setTeamA2(null);
    setTeamB1(null);
    setTeamB2(null);
    setScoreA('');
    setScoreB('');
    setPickingSlot(null);
    setPlayerSearch('');
    setMatchModalVisible(true);
  }

  function openEditMatch(match: Match) {
    setEditingMatchId(match.id);
    setTeamA1(match.team_a_player1);
    setTeamA2(match.team_a_player2);
    setTeamB1(match.team_b_player1);
    setTeamB2(match.team_b_player2);
    setScoreA(String(match.score_a));
    setScoreB(String(match.score_b));
    setPickingSlot(null);
    setPlayerSearch('');
    setMatchModalVisible(true);
  }

  function closeMatchModal() {
    setMatchModalVisible(false);
    setEditingMatchId(null);
    setPickingSlot(null);
    setPlayerSearch('');
  }

  function openPlayerPicker(slot: 'a1' | 'a2' | 'b1' | 'b2') {
    setPlayerSearch('');
    setPickingSlot(slot);
  }

  function closePlayerPicker() {
    setPickingSlot(null);
    setPlayerSearch('');
  }

  function memberName(id: number | null): string {
    if (id == null) return '선수 선택';
    return members.find((m) => m.id === id)?.name ?? `회원 #${id}`;
  }

  function currentSlotMemberId(
    slot: 'a1' | 'a2' | 'b1' | 'b2' | null,
  ): number | null {
    if (slot === 'a1') return teamA1;
    if (slot === 'a2') return teamA2;
    if (slot === 'b1') return teamB1;
    if (slot === 'b2') return teamB2;
    return null;
  }

  function assignPlayer(slot: 'a1' | 'a2' | 'b1' | 'b2', memberId: number) {
    const taken = [teamA1, teamA2, teamB1, teamB2].filter(
      (id) => id != null && id !== currentSlotMemberId(slot),
    );
    if (taken.includes(memberId)) {
      showAlert('안내', '이미 다른 자리에 선택된 회원입니다.');
      return;
    }
    if (slot === 'a1') setTeamA1(memberId);
    if (slot === 'a2') setTeamA2(memberId);
    if (slot === 'b1') setTeamB1(memberId);
    if (slot === 'b2') setTeamB2(memberId);
    closePlayerPicker();
  }

  function submitMatch() {
    if (selectedId == null) return;
    if (teamA1 == null || teamA2 == null || teamB1 == null || teamB2 == null) {
      showAlert('안내', 'A팀·B팀 선수 4명을 모두 선택하세요.');
      return;
    }
    const a = Number(scoreA);
    const b = Number(scoreB);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) {
      showAlert('안내', '점수는 0 이상 정수로 입력하세요.');
      return;
    }
    if (a === b) {
      showAlert('안내', '동점은 등록할 수 없습니다.');
      return;
    }
    saveMatchMutation.mutate({
      sessionId: selectedId,
      matchId: editingMatchId,
      payload: {
        team_a_player1: teamA1,
        team_a_player2: teamA2,
        team_b_player1: teamB1,
        team_b_player2: teamB2,
        score_a: a,
        score_b: b,
      },
    });
  }

  function confirmDeleteMatch(match: Match) {
    if (selectedId == null) return;
    const message = `${match.score_a}:${match.score_b} 경기를 삭제할까요?`;
    if (Platform.OS === 'web') {
      if (window.confirm(message)) {
        deleteMatchMutation.mutate({
          sessionId: selectedId,
          matchId: match.id,
        });
      }
      return;
    }
    Alert.alert('경기 삭제', message, [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: () =>
          deleteMatchMutation.mutate({
            sessionId: selectedId,
            matchId: match.id,
          }),
      },
    ]);
  }

  if (selectedId != null) {
    return (
      <>
        <SessionDetailView
          session={selected}
          detailTab={detailTab}
          onDetailTabChange={setDetailTab}
          members={attendanceList}
          totalMemberCount={members.length}
          attendedMembers={attendedMembers}
          matches={matches}
          loading={
            sessionDetailQuery.isLoading ||
            membersQuery.isLoading ||
            (!!selectedId && sessionDetailQuery.isFetching && !selected)
          }
          matchesLoading={matchesQuery.isLoading}
          shuttlecock={shuttlecockQuery.data ?? null}
          shuttlecockLoading={shuttlecockQuery.isLoading}
          shuttlecockError={shuttlecockQuery.error?.message}
          savingShuttlecock={saveShuttlecockMutation.isPending}
          onSaveShuttlecock={(payload) => {
            if (selectedId == null) return;
            saveShuttlecockMutation.mutate({ sessionId: selectedId, payload });
          }}
          error={
            sessionDetailQuery.error?.message ??
            membersQuery.error?.message ??
            matchesQuery.error?.message
          }
          search={memberSearch}
          onSearchChange={setMemberSearch}
          attendanceFilter={attendanceFilter}
          onAttendanceFilterChange={setAttendanceFilter}
          onToggle={toggleAttendance}
          toggling={
            addAttendanceMutation.isPending ||
            removeAttendanceMutation.isPending
          }
          user={user}
          isAdmin={isAdmin}
          onOpenMatchModal={openMatchModal}
          onEditMatch={openEditMatch}
          onDeleteMatch={confirmDeleteMatch}
          deletingMatch={deleteMatchMutation.isPending}
          onLogout={logout}
          onBack={() => {
            setSelectedId(null);
            setMemberSearch('');
            setAttendanceFilter('all');
            setDetailTab('attendance');
            closeMatchModal();
          }}
          onRefresh={() => {
            sessionDetailQuery.refetch();
            membersQuery.refetch();
            matchesQuery.refetch();
            shuttlecockQuery.refetch();
          }}
          refreshing={
            sessionDetailQuery.isRefetching ||
            membersQuery.isRefetching ||
            matchesQuery.isRefetching ||
            shuttlecockQuery.isRefetching
          }
          bottomInset={insets.bottom}
          topInset={insets.top}
        />

        <Modal
          visible={matchModalVisible}
          animationType="slide"
          transparent
        >
          <View style={styles.modalBackdrop}>
            <View
              style={[
                styles.modalCard,
                { paddingBottom: Math.max(insets.bottom, 20) },
              ]}
            >
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <Text style={styles.modalTitle}>
                  {editingMatchId == null ? '경기 등록' : '경기 수정'}
                </Text>
                <Text style={styles.modalHint}>
                  출석한 회원만 선택할 수 있습니다 (2 vs 2)
                </Text>

                {attendedMembers.length < 4 ? (
                  <Text style={styles.matchWarn}>
                    출석 인원이 4명 이상이어야 경기를 등록할 수 있습니다.
                  </Text>
                ) : (
                  <>
                    <Text style={styles.fieldLabel}>A팀</Text>
                    <View style={styles.teamRow}>
                      <Pressable
                        style={[
                          styles.playerPick,
                          teamA1 != null && styles.playerPickFilled,
                        ]}
                        onPress={() => openPlayerPicker('a1')}
                      >
                        <Text style={styles.playerPickLabel}>선수 1</Text>
                        <Text style={styles.playerPickText}>
                          {memberName(teamA1)}
                        </Text>
                      </Pressable>
                      <Pressable
                        style={[
                          styles.playerPick,
                          teamA2 != null && styles.playerPickFilled,
                        ]}
                        onPress={() => openPlayerPicker('a2')}
                      >
                        <Text style={styles.playerPickLabel}>선수 2</Text>
                        <Text style={styles.playerPickText}>
                          {memberName(teamA2)}
                        </Text>
                      </Pressable>
                    </View>

                    <Text style={[styles.fieldLabel, styles.fieldSpaced]}>
                      B팀
                    </Text>
                    <View style={styles.teamRow}>
                      <Pressable
                        style={[
                          styles.playerPick,
                          teamB1 != null && styles.playerPickFilled,
                        ]}
                        onPress={() => openPlayerPicker('b1')}
                      >
                        <Text style={styles.playerPickLabel}>선수 1</Text>
                        <Text style={styles.playerPickText}>
                          {memberName(teamB1)}
                        </Text>
                      </Pressable>
                      <Pressable
                        style={[
                          styles.playerPick,
                          teamB2 != null && styles.playerPickFilled,
                        ]}
                        onPress={() => openPlayerPicker('b2')}
                      >
                        <Text style={styles.playerPickLabel}>선수 2</Text>
                        <Text style={styles.playerPickText}>
                          {memberName(teamB2)}
                        </Text>
                      </Pressable>
                    </View>

                    <Text style={[styles.fieldLabel, styles.fieldSpaced]}>
                      점수
                    </Text>
                    <View style={styles.scoreRow}>
                      <TextInput
                        style={[styles.input, styles.scoreInput]}
                        value={scoreA}
                        onChangeText={setScoreA}
                        placeholder="A"
                        placeholderTextColor={colors.textSecondary}
                        keyboardType="number-pad"
                      />
                      <Text style={styles.scoreColon}>:</Text>
                      <TextInput
                        style={[styles.input, styles.scoreInput]}
                        value={scoreB}
                        onChangeText={setScoreB}
                        placeholder="B"
                        placeholderTextColor={colors.textSecondary}
                        keyboardType="number-pad"
                      />
                    </View>
                  </>
                )}

                <View style={styles.modalActions}>
                  <Pressable style={styles.cancelBtn} onPress={closeMatchModal}>
                    <Text style={styles.cancelText}>취소</Text>
                  </Pressable>
                  <Pressable
                    style={[
                      styles.saveBtn,
                      (saveMatchMutation.isPending ||
                        attendedMembers.length < 4) &&
                        styles.disabled,
                    ]}
                    disabled={
                      saveMatchMutation.isPending ||
                      attendedMembers.length < 4
                    }
                    onPress={submitMatch}
                  >
                    {saveMatchMutation.isPending ? (
                      <ActivityIndicator color={colors.white} />
                    ) : (
                      <Text style={styles.saveText}>
                        {editingMatchId == null ? '등록' : '저장'}
                      </Text>
                    )}
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>

        <Modal
          visible={pickingSlot != null}
          animationType="slide"
          transparent
          onRequestClose={closePlayerPicker}
        >
          <View style={styles.modalBackdrop}>
            <View
              style={[
                styles.pickerSheet,
                { paddingBottom: Math.max(insets.bottom, 16) },
              ]}
            >
              <View style={styles.pickerHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle}>
                    {pickingSlot ? slotLabels[pickingSlot] : '선수 선택'}
                  </Text>
                  <Text style={styles.modalHint}>
                    이름으로 검색한 뒤 탭해서 선택하세요
                  </Text>
                </View>
                <Pressable onPress={closePlayerPicker} hitSlop={8}>
                  <Text style={styles.clearText}>닫기</Text>
                </Pressable>
              </View>

              <View style={styles.searchBox}>
                <TextInput
                  style={styles.searchInput}
                  placeholder="이름 검색"
                  placeholderTextColor={colors.textSecondary}
                  value={playerSearch}
                  onChangeText={setPlayerSearch}
                  autoCorrect={false}
                  autoCapitalize="none"
                  autoFocus
                />
                {playerSearch.length > 0 && (
                  <Pressable onPress={() => setPlayerSearch('')} hitSlop={8}>
                    <Text style={styles.clearText}>지우기</Text>
                  </Pressable>
                )}
              </View>

              <Text style={styles.searchResultHint}>
                {playerSearch.trim()
                  ? `"${playerSearch.trim()}" 결과 ${pickerCandidates.length}명`
                  : `출석 회원 ${pickerCandidates.length}명`}
              </Text>

              <FlatList
                data={pickerCandidates}
                keyExtractor={(item) => String(item.id)}
                keyboardShouldPersistTaps="handled"
                style={styles.pickerList}
                contentContainerStyle={
                  pickerCandidates.length === 0
                    ? styles.pickerListEmpty
                    : { paddingBottom: 8 }
                }
                ListEmptyComponent={
                  <View style={styles.emptyBox}>
                    <Text style={styles.emptyText}>
                      {playerSearch.trim()
                        ? '검색 결과가 없습니다'
                        : '출석한 회원이 없습니다'}
                    </Text>
                  </View>
                }
                ItemSeparatorComponent={() => (
                  <View style={styles.separator} />
                )}
                renderItem={({ item }) => {
                  const currentId = currentSlotMemberId(pickingSlot);
                  const takenElsewhere =
                    [teamA1, teamA2, teamB1, teamB2].includes(item.id) &&
                    item.id !== currentId;
                  const isCurrent = item.id === currentId;
                  return (
                    <Pressable
                      style={({ pressed }) => [
                        styles.pickerRow,
                        isCurrent && styles.pickerRowCurrent,
                        takenElsewhere && styles.pickerRowDisabled,
                        pressed && !takenElsewhere && styles.pressed,
                      ]}
                      disabled={takenElsewhere}
                      onPress={() => {
                        if (pickingSlot == null) return;
                        assignPlayer(pickingSlot, item.id);
                      }}
                    >
                      <View style={styles.pickerAvatar}>
                        <Text style={styles.pickerAvatarText}>
                          {item.name.slice(0, 1)}
                        </Text>
                      </View>
                      <View style={styles.memberInfo}>
                        <Text style={styles.pickerName}>{item.name}</Text>
                        <Text style={styles.memberMeta}>
                          {takenElsewhere
                            ? '다른 자리에 선택됨'
                            : isCurrent
                              ? '현재 선택'
                              : `${item.wins ?? 0}승 ${item.losses ?? 0}패`}
                        </Text>
                      </View>
                      {isCurrent && (
                        <Text style={styles.checkboxMarkOn}>✓</Text>
                      )}
                    </Pressable>
                  );
                }}
              />
            </View>
          </View>
        </Modal>
      </>
    );
  }

  return (
    <View style={styles.container}>
      <LinearGradient
        colors={[colors.court, colors.courtMid, '#147A55']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.hero, { paddingTop: insets.top + 18 }]}
      >
        <AccountBadge user={user} onLogout={logout} />
        <Text style={[styles.eyebrow, styles.eyebrowSpaced]}>SESSIONS</Text>
        <Text style={styles.brand}>정기 모임</Text>
        <Text style={styles.brandSub}>출석과 경기 결과를 한곳에서 관리하세요</Text>
        <View style={styles.heroActions}>
          {isAdmin ? (
            <Pressable style={styles.addBtn} onPress={openCreate}>
              <Text style={styles.addBtnText}>+ 모임 만들기</Text>
            </Pressable>
          ) : null}
        </View>
      </LinearGradient>

      <View style={styles.sheet}>
        <StateView
          loading={sessionsQuery.isLoading}
          error={sessionsQuery.error?.message}
          empty={!sessionsQuery.isLoading && sessions.length === 0}
          emptyText="아직 모임이 없습니다. 모임을 만들어 보세요."
        >
          <FlatList
            data={sessions}
            keyExtractor={(item) => String(item.id)}
            contentContainerStyle={[
              styles.list,
              { paddingBottom: insets.bottom + 24 },
            ]}
            refreshControl={
              <RefreshControl
                refreshing={sessionsQuery.isRefetching}
                tintColor={colors.primary}
                colors={[colors.primary]}
                onRefresh={() => sessionsQuery.refetch()}
              />
            }
            ListHeaderComponent={
              <Text style={styles.sectionTitle}>모임 목록</Text>
            }
            ItemSeparatorComponent={() => <View style={styles.separator} />}
            renderItem={({ item }) => (
              <Pressable
                style={({ pressed }) => [
                  styles.sessionRow,
                  pressed && styles.pressed,
                ]}
                onPress={() => setSelectedId(item.id)}
              >
                <View style={styles.sessionLeft}>
                  <Text style={styles.sessionDate}>
                    {formatDisplayDate(item.session_date)}
                  </Text>
                  <Text style={styles.sessionTitle}>
                    {formatSessionTitle(item.title, item.session_date)}
                  </Text>
                  {!!item.place && (
                    <Text style={styles.sessionPlace}>{item.place}</Text>
                  )}
                </View>
                <View style={styles.sessionRight}>
                  <Text style={styles.attendCount}>{item.attend_count}</Text>
                  <Text style={styles.attendLabel}>명 출석</Text>
                </View>
              </Pressable>
            )}
          />
        </StateView>

        {!sessionsQuery.isLoading &&
          !sessionsQuery.error &&
          sessions.length === 0 &&
          isAdmin && (
            <View style={styles.emptyAction}>
              <Pressable style={styles.emptyAddBtn} onPress={openCreate}>
                <Text style={styles.emptyAddText}>첫 모임 만들기</Text>
              </Pressable>
            </View>
          )}
      </View>

      <Modal visible={createVisible} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              { paddingBottom: Math.max(insets.bottom, 20) },
            ]}
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.modalTitle}>모임 만들기</Text>
              <Text style={styles.modalHint}>
                날짜를 고르면 제목이 자동으로 채워집니다
              </Text>

              <Text style={styles.fieldLabel}>날짜</Text>
              <Text style={styles.dateSelected}>
                {formatDisplayDate(sessionDate)}
              </Text>
              <MonthCalendar
                key={createVisible ? 'open' : 'closed'}
                value={sessionDate}
                onChange={onCreateDateChange}
              />

              <Text style={[styles.fieldLabel, styles.fieldSpaced]}>제목</Text>
              <TextInput
                style={styles.input}
                value={title}
                onChangeText={setTitle}
                placeholder="11월 21일 정기 모임 (토)"
                placeholderTextColor={colors.textSecondary}
              />

              <Text style={[styles.fieldLabel, styles.fieldSpaced]}>장소</Text>
              <TextInput
                style={styles.input}
                value={place}
                onChangeText={setPlace}
                placeholder="일광초등학교"
                placeholderTextColor={colors.textSecondary}
              />

              <View style={styles.modalActions}>
                <Pressable
                  style={styles.cancelBtn}
                  onPress={() => setCreateVisible(false)}
                >
                  <Text style={styles.cancelText}>취소</Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.saveBtn,
                    createMutation.isPending && styles.disabled,
                  ]}
                  disabled={createMutation.isPending}
                  onPress={submitCreate}
                >
                  {createMutation.isPending ? (
                    <ActivityIndicator color={colors.white} />
                  ) : (
                    <Text style={styles.saveText}>만들기</Text>
                  )}
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function SessionDetailView({
  session,
  detailTab,
  onDetailTabChange,
  members,
  totalMemberCount,
  attendedMembers,
  matches,
  loading,
  matchesLoading,
  shuttlecock,
  shuttlecockLoading,
  shuttlecockError,
  savingShuttlecock,
  onSaveShuttlecock,
  error,
  search,
  onSearchChange,
  attendanceFilter,
  onAttendanceFilterChange,
  onToggle,
  toggling,
  isAdmin,
  onOpenMatchModal,
  onEditMatch,
  onDeleteMatch,
  deletingMatch,
  user,
  onLogout,
  onBack,
  onRefresh,
  refreshing,
  bottomInset,
  topInset,
}: {
  session: Session | null;
  detailTab: DetailTab;
  onDetailTabChange: (tab: DetailTab) => void;
  members: Member[];
  totalMemberCount: number;
  attendedMembers: Member[];
  matches: Match[];
  loading: boolean;
  matchesLoading: boolean;
  shuttlecock: SessionShuttlecock | null;
  shuttlecockLoading: boolean;
  shuttlecockError?: string;
  savingShuttlecock: boolean;
  onSaveShuttlecock: (payload: SessionShuttlecockInput) => void;
  error?: string;
  search: string;
  onSearchChange: (v: string) => void;
  attendanceFilter: 'all' | 'checked' | 'unchecked';
  onAttendanceFilterChange: (v: 'all' | 'checked' | 'unchecked') => void;
  onToggle: (memberId: number) => void;
  toggling: boolean;
  isAdmin: boolean;
  onOpenMatchModal: () => void;
  onEditMatch: (match: Match) => void;
  onDeleteMatch: (match: Match) => void;
  deletingMatch: boolean;
  user: AuthUser | null;
  onLogout: () => void;
  onBack: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  bottomInset: number;
  topInset: number;
}) {
  const attendedSet = useMemo(
    () => new Set(session?.attended_member_ids ?? []),
    [session?.attended_member_ids],
  );

  return (
    <View style={styles.container}>
      <View style={[styles.checkHeader, { paddingTop: topInset + 12 }]}>
        <Pressable style={styles.backBtn} onPress={onBack} hitSlop={8}>
          <Text style={styles.backText}>← 목록</Text>
        </Pressable>
        <View style={styles.detailBadgeWrap}>
          <AccountBadge user={user} onLogout={onLogout} />
        </View>
        {session ? (
          <>
            <Text style={styles.checkDate}>
              {formatDisplayDate(session.session_date)}
            </Text>
            <Text style={styles.checkTitle}>
              {formatSessionTitle(session.title, session.session_date)}
            </Text>
            {!!session.place && (
              <Text style={styles.checkPlace}>{session.place}</Text>
            )}
            <View style={styles.checkSummary}>
              <Text style={styles.checkSummaryValue}>
                {session.attend_count}
              </Text>
              <Text style={styles.checkSummaryLabel}>명 출석</Text>
              <Text style={styles.checkSummarySep}>·</Text>
              <Text style={styles.checkSummaryValue}>{matches.length}</Text>
              <Text style={styles.checkSummaryLabel}>경기</Text>
            </View>
          </>
        ) : (
          <Text style={styles.checkTitle}>모임 불러오는 중…</Text>
        )}

        <View style={styles.segment}>
          <Pressable
            style={[
              styles.segmentBtn,
              detailTab === 'attendance' && styles.segmentBtnOn,
            ]}
            onPress={() => onDetailTabChange('attendance')}
          >
            <Text
              style={[
                styles.segmentText,
                detailTab === 'attendance' && styles.segmentTextOn,
              ]}
            >
              출석
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.segmentBtn,
              detailTab === 'matches' && styles.segmentBtnOn,
            ]}
            onPress={() => onDetailTabChange('matches')}
          >
            <Text
              style={[
                styles.segmentText,
                detailTab === 'matches' && styles.segmentTextOn,
              ]}
            >
              경기
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.segmentBtn,
              detailTab === 'inventory' && styles.segmentBtnOn,
            ]}
            onPress={() => onDetailTabChange('inventory')}
          >
            <Text
              style={[
                styles.segmentText,
                detailTab === 'inventory' && styles.segmentTextOn,
              ]}
            >
              재고
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.checkBody}>
        {detailTab === 'attendance' ? (
          <View style={styles.tabPanel}>
            <View style={styles.attendanceSummaryBar}>
              <Text style={styles.attendanceSummaryText}>
                출석 {attendedSet.size} / 전체 {totalMemberCount}명
              </Text>
              {!isAdmin ? (
                <Text style={styles.attendanceReadonlyHint}>조회만 가능</Text>
              ) : (
                <Text style={styles.attendanceTapHint}>이름 탭해서 체크</Text>
              )}
            </View>

            <View style={styles.filterRow}>
              {(
                [
                  { key: 'all', label: '전체' },
                  { key: 'checked', label: '출석' },
                  { key: 'unchecked', label: '미출석' },
                ] as const
              ).map((chip) => {
                const on = attendanceFilter === chip.key;
                return (
                  <Pressable
                    key={chip.key}
                    style={[styles.filterChip, on && styles.filterChipOn]}
                    onPress={() => onAttendanceFilterChange(chip.key)}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        on && styles.filterChipTextOn,
                      ]}
                    >
                      {chip.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.searchBox}>
              <TextInput
                style={styles.searchInput}
                placeholder="이름 검색"
                placeholderTextColor={colors.textSecondary}
                value={search}
                onChangeText={onSearchChange}
                autoCorrect={false}
                autoCapitalize="none"
                clearButtonMode="while-editing"
              />
              {search.length > 0 && (
                <Pressable onPress={() => onSearchChange('')} hitSlop={8}>
                  <Text style={styles.clearText}>지우기</Text>
                </Pressable>
              )}
            </View>

            <StateView
              loading={loading}
              error={error}
              empty={
                !loading &&
                totalMemberCount === 0 &&
                !search.trim() &&
                attendanceFilter === 'all'
              }
              emptyText="등록된 회원이 없습니다. 회원 탭에서 먼저 추가하세요."
            >
              <FlatList
                style={styles.flexList}
                data={members}
                keyExtractor={(item) => String(item.id)}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                contentContainerStyle={{ paddingBottom: bottomInset + 24 }}
                refreshControl={
                  <RefreshControl
                    refreshing={refreshing}
                    tintColor={colors.primary}
                    colors={[colors.primary]}
                    onRefresh={onRefresh}
                  />
                }
                ListEmptyComponent={
                  <View style={styles.emptyBox}>
                    <Text style={styles.emptyText}>
                      {search.trim()
                        ? `“${search.trim()}” 검색 결과가 없습니다`
                        : attendanceFilter === 'checked'
                          ? '출석한 회원이 없습니다'
                          : attendanceFilter === 'unchecked'
                            ? '미출석 회원이 없습니다'
                            : '회원이 없습니다'}
                    </Text>
                  </View>
                }
                ItemSeparatorComponent={() => <View style={styles.separator} />}
                renderItem={({ item }) => {
                  const checked = attendedSet.has(item.id);
                  return (
                    <Pressable
                      style={({ pressed }) => [
                        styles.attendRow,
                        checked && styles.attendRowOn,
                        pressed && styles.pressed,
                      ]}
                      disabled={!isAdmin || toggling || !session}
                      onPress={() => onToggle(item.id)}
                    >
                      <View style={styles.attendRowMain}>
                        <Text
                          style={[
                            styles.attendName,
                            checked && styles.attendNameOn,
                          ]}
                          numberOfLines={1}
                        >
                          {item.name}
                        </Text>
                        {!!item.grade && (
                          <Text style={styles.attendGrade}>{item.grade}</Text>
                        )}
                      </View>
                      <View
                        style={[
                          styles.attendToggle,
                          checked && styles.attendToggleOn,
                        ]}
                      >
                        <Text
                          style={[
                            styles.attendToggleText,
                            checked && styles.attendToggleTextOn,
                          ]}
                        >
                          {checked ? '출석' : '체크'}
                        </Text>
                      </View>
                    </Pressable>
                  );
                }}
              />
            </StateView>
          </View>
        ) : detailTab === 'matches' ? (
          <>
            <View style={styles.matchToolbar}>
              <Text style={styles.matchCount}>
                {attendedMembers.length}명 출석 · {matches.length}경기
              </Text>
              {isAdmin ? (
                <Pressable style={styles.matchAddBtn} onPress={onOpenMatchModal}>
                  <Text style={styles.matchAddText}>+ 경기 등록</Text>
                </Pressable>
              ) : null}
            </View>

            <StateView
              loading={matchesLoading || loading}
              error={error}
              empty={!matchesLoading && matches.length === 0}
              emptyText="아직 경기가 없습니다. 출석 후 경기를 등록하세요."
            >
              <FlatList
                data={matches}
                keyExtractor={(item) => String(item.id)}
                contentContainerStyle={{ paddingBottom: bottomInset + 24 }}
                refreshControl={
                  <RefreshControl
                    refreshing={refreshing}
                    tintColor={colors.primary}
                    colors={[colors.primary]}
                    onRefresh={onRefresh}
                  />
                }
                ItemSeparatorComponent={() => (
                  <View style={styles.separator} />
                )}
                renderItem={({ item }) => {
                  const aWon = item.score_a > item.score_b;
                  return (
                    <View style={styles.matchRow}>
                      <View style={styles.matchTeams}>
                        <Text
                          style={[
                            styles.matchTeamLine,
                            aWon && styles.matchWinner,
                          ]}
                        >
                          {item.team_a_player1_name} · {item.team_a_player2_name}
                        </Text>
                        <Text style={styles.matchVs}>vs</Text>
                        <Text
                          style={[
                            styles.matchTeamLine,
                            !aWon && styles.matchWinner,
                          ]}
                        >
                          {item.team_b_player1_name} · {item.team_b_player2_name}
                        </Text>
                      </View>
                      <View style={styles.matchRight}>
                        <Text style={styles.matchScore}>
                          {item.score_a}:{item.score_b}
                        </Text>
                        {isAdmin ? (
                          <View style={styles.matchActions}>
                            <Pressable
                              onPress={() => onEditMatch(item)}
                              hitSlop={8}
                            >
                              <Text style={styles.matchEdit}>수정</Text>
                            </Pressable>
                            <Pressable
                              disabled={deletingMatch}
                              onPress={() => onDeleteMatch(item)}
                              hitSlop={8}
                            >
                              <Text style={styles.matchDelete}>삭제</Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  );
                }}
              />
            </StateView>
          </>
        ) : (
          <ShuttlecockInventoryPanel
            data={shuttlecock}
            members={members}
            loading={shuttlecockLoading}
            error={shuttlecockError}
            isAdmin={isAdmin}
            saving={savingShuttlecock}
            onSave={onSaveShuttlecock}
            onRefresh={onRefresh}
            refreshing={refreshing}
            bottomInset={bottomInset}
          />
        )}
      </View>
    </View>
  );
}

function ShuttlecockInventoryPanel({
  data,
  members,
  loading,
  error,
  isAdmin,
  saving,
  onSave,
  onRefresh,
  refreshing,
  bottomInset,
}: {
  data: SessionShuttlecock | null;
  members: Member[];
  loading: boolean;
  error?: string;
  isAdmin: boolean;
  saving: boolean;
  onSave: (payload: SessionShuttlecockInput) => void;
  onRefresh: () => void;
  refreshing: boolean;
  bottomInset: number;
}) {
  const [previousTube, setPreviousTube] = useState('');
  const [previousEa, setPreviousEa] = useState('');
  const [incomingTube, setIncomingTube] = useState('');
  const [incomingEa, setIncomingEa] = useState('');
  const [soldTube, setSoldTube] = useState('');
  const [soldEa, setSoldEa] = useState('');
  const [salesDetails, setSalesDetails] = useState('');
  const [dutyIds, setDutyIds] = useState<number[]>([]);
  const [dutyPickerOpen, setDutyPickerOpen] = useState(false);
  const [dutySearch, setDutySearch] = useState('');

  useEffect(() => {
    if (!data) return;
    setPreviousTube(String(data.previous_tube ?? 0));
    setPreviousEa(String(data.previous_ea ?? 0));
    setIncomingTube(String(data.incoming_tube ?? 0));
    setIncomingEa(String(data.incoming_ea ?? 0));
    setSoldTube(String(data.sold_tube ?? 0));
    setSoldEa(String(data.sold_ea ?? 0));
    setSalesDetails(data.sales_details ?? '');

    const parts = String(data.duty_names ?? '')
      .split(/[,，、/]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 2);
    const byName = new Map(members.map((m) => [m.name, m.id]));
    const ids = parts
      .map((name) => byName.get(name))
      .filter((id): id is number => typeof id === 'number');
    setDutyIds(ids);
  }, [data, members]);

  const dutyCandidates = useMemo(() => {
    const q = dutySearch.trim().toLowerCase();
    const sorted = [...members].sort((a, b) =>
      a.name.localeCompare(b.name, 'ko'),
    );
    if (!q) return sorted;
    return sorted.filter((m) => m.name.toLowerCase().includes(q));
  }, [members, dutySearch]);

  const selectedDutyNames = useMemo(() => {
    const map = new Map(members.map((m) => [m.id, m.name]));
    return dutyIds
      .map((id) => map.get(id))
      .filter((name): name is string => !!name);
  }, [dutyIds, members]);

  const previewCurrent = useMemo(() => {
    const pt = parseQtyText(previousTube);
    const pe = parseQtyText(previousEa);
    const it = parseQtyText(incomingTube);
    const ie = parseQtyText(incomingEa);
    const st = parseQtyText(soldTube);
    const se = parseQtyText(soldEa);
    if ([pt, pe, it, ie, st, se].some((n) => Number.isNaN(n))) {
      return null;
    }
    const total = toPieces(pt, pe) + toPieces(it, ie) - toPieces(st, se);
    if (total < 0) return null;
    return fromPieces(total);
  }, [
    previousTube,
    previousEa,
    incomingTube,
    incomingEa,
    soldTube,
    soldEa,
  ]);

  function toggleDuty(memberId: number) {
    setDutyIds((prev) => {
      if (prev.includes(memberId)) {
        return prev.filter((id) => id !== memberId);
      }
      if (prev.length >= 2) {
        showAlert('당번 선택', '당번은 최대 2명까지 선택할 수 있습니다.');
        return prev;
      }
      return [...prev, memberId];
    });
  }

  function handleSave() {
    const pt = parseQtyText(previousTube);
    const pe = parseQtyText(previousEa);
    const it = parseQtyText(incomingTube);
    const ie = parseQtyText(incomingEa);
    const st = parseQtyText(soldTube);
    const se = parseQtyText(soldEa);
    if ([pt, pe, it, ie, st, se].some((n) => Number.isNaN(n))) {
      showAlert('입력 오류', '통/개 수량은 0 이상 정수여야 합니다.');
      return;
    }
    onSave({
      previous_tube: pt,
      previous_ea: pe,
      incoming_tube: it,
      incoming_ea: ie,
      sold_tube: st,
      sold_ea: se,
      sales_details: salesDetails.trim(),
      duty_names: selectedDutyNames.slice(0, 2).join(', '),
    });
  }

  return (
    <StateView loading={loading} error={error} empty={false}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: bottomInset + 28 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.primary}
            colors={[colors.primary]}
            onRefresh={onRefresh}
          />
        }
      >

        <Text style={styles.inventoryFieldLabel}>당번 (최대 2명)</Text>
        <Pressable
          style={[
            styles.dutyPickFull,
            selectedDutyNames.length > 0 && styles.dutyPickFilled,
            !isAdmin && styles.inventoryReadonly,
          ]}
          disabled={!isAdmin}
          onPress={() => {
            setDutySearch('');
            setDutyPickerOpen(true);
          }}
        >
          <Text style={styles.dutyPickText}>
            {selectedDutyNames.length > 0
              ? selectedDutyNames.join(', ')
              : '당번 선택'}
          </Text>
          <Text style={styles.dutyPickCount}>{selectedDutyNames.length}/2</Text>
        </Pressable>
        {isAdmin && selectedDutyNames.length > 0 ? (
          <Pressable
            onPress={() => setDutyIds([])}
            hitSlop={8}
            style={styles.dutyClearWrap}
          >
            <Text style={styles.dutyClearText}>당번 비우기</Text>
          </Pressable>
        ) : null}

        <InventoryQtyRow
          label="전일재고"
          tube={previousTube}
          ea={previousEa}
          onTubeChange={setPreviousTube}
          onEaChange={setPreviousEa}
          editable={isAdmin}
        />
        <InventoryQtyRow
          label="당일수입"
          tube={incomingTube}
          ea={incomingEa}
          onTubeChange={setIncomingTube}
          onEaChange={setIncomingEa}
          editable={isAdmin}
        />
        <InventoryQtyRow
          label="당일판매"
          tube={soldTube}
          ea={soldEa}
          onTubeChange={setSoldTube}
          onEaChange={setSoldEa}
          editable={isAdmin}
        />

        <View style={styles.inventoryCurrentBox}>
          <Text style={styles.inventoryCurrentLabel}>당일재고 (자동 계산)</Text>
          <Text style={styles.inventoryCurrentValue}>
            {previewCurrent
              ? formatStock(previewCurrent.tube, previewCurrent.ea)
              : '수량 확인 필요'}
          </Text>
        </View>

        <Text style={styles.inventoryFieldLabel}>판매내역</Text>
        <TextInput
          style={[styles.inventoryTextArea, !isAdmin && styles.inventoryReadonly]}
          value={salesDetails}
          onChangeText={setSalesDetails}
          editable={isAdmin}
          multiline
          numberOfLines={4}
          textAlignVertical="top"
          placeholder="예: 이미정 콕 1타 / 정영환 콕 1타"
          placeholderTextColor={colors.textSecondary}
        />

        {isAdmin ? (
          <Pressable
            style={[styles.inventorySaveBtn, saving && styles.inventorySaveDisabled]}
            disabled={saving}
            onPress={handleSave}
          >
            {saving ? (
              <ActivityIndicator color={colors.court} />
            ) : (
              <Text style={styles.inventorySaveText}>재고 저장</Text>
            )}
          </Pressable>
        ) : (
          <Text style={styles.inventoryHint}>일반 계정은 조회만 가능합니다.</Text>
        )}
      </ScrollView>

      <Modal
        visible={dutyPickerOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setDutyPickerOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.pickerSheet,
              { paddingBottom: Math.max(bottomInset, 16) },
            ]}
          >
            <View style={styles.pickerHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>당번 선택</Text>
                <Text style={styles.modalHint}>
                  최대 2명까지 선택할 수 있습니다 ({dutyIds.length}/2)
                </Text>
              </View>
              <Pressable onPress={() => setDutyPickerOpen(false)} hitSlop={8}>
                <Text style={styles.clearText}>완료</Text>
              </Pressable>
            </View>
            <View style={styles.searchBox}>
              <TextInput
                style={styles.searchInput}
                placeholder="이름 검색"
                placeholderTextColor={colors.textSecondary}
                value={dutySearch}
                onChangeText={setDutySearch}
                autoCorrect={false}
                autoCapitalize="none"
                clearButtonMode="while-editing"
              />
            </View>
            <FlatList
              data={dutyCandidates}
              keyExtractor={(item) => String(item.id)}
              keyboardShouldPersistTaps="handled"
              ItemSeparatorComponent={() => <View style={styles.separator} />}
              renderItem={({ item }) => {
                const selected = dutyIds.includes(item.id);
                const locked = !selected && dutyIds.length >= 2;
                return (
                  <Pressable
                    style={[styles.pickerRow, locked && { opacity: 0.4 }]}
                    disabled={locked}
                    onPress={() => toggleDuty(item.id)}
                  >
                    <Text style={styles.pickerName}>{item.name}</Text>
                    {selected ? (
                      <Text style={styles.checkboxMarkOn}>✓</Text>
                    ) : null}
                  </Pressable>
                );
              }}
            />
          </View>
        </View>
      </Modal>
    </StateView>
  );
}

function InventoryQtyRow({
  label,
  tube,
  ea,
  onTubeChange,
  onEaChange,
  editable,
}: {
  label: string;
  tube: string;
  ea: string;
  onTubeChange: (v: string) => void;
  onEaChange: (v: string) => void;
  editable: boolean;
}) {
  return (
    <View style={styles.inventoryRow}>
      <Text style={styles.inventoryRowLabel}>{label}</Text>
      <View style={styles.inventoryQtyGroup}>
        <TextInput
          style={[styles.inventoryQtyInput, !editable && styles.inventoryReadonly]}
          value={tube}
          onChangeText={onTubeChange}
          editable={editable}
          keyboardType="number-pad"
          placeholder="0"
          placeholderTextColor={colors.textSecondary}
        />
        <Text style={styles.inventoryUnit}>통</Text>
        <TextInput
          style={[styles.inventoryQtyInput, !editable && styles.inventoryReadonly]}
          value={ea}
          onChangeText={onEaChange}
          editable={editable}
          keyboardType="number-pad"
          placeholder="0"
          placeholderTextColor={colors.textSecondary}
        />
        <Text style={styles.inventoryUnit}>개</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  hero: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 34,
  },
  eyebrow: {
    fontFamily: fonts.display,
    fontSize: 14,
    letterSpacing: 3,
    color: colors.lime,
    marginBottom: 6,
  },
  brand: {
    fontFamily: fonts.bodyBold,
    fontSize: 28,
    color: colors.textOnDark,
  },
  brandSub: {
    marginTop: 4,
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textOnDarkMuted,
  },
  eyebrowSpaced: {
    marginTop: 14,
  },
  heroActions: {
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  addBtn: {
    alignSelf: 'flex-start',
    backgroundColor: colors.lime,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
  },
  addBtnText: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.court,
  },
  detailBadgeWrap: {
    marginBottom: 12,
  },
  sheet: {
    flex: 1,
    marginTop: -16,
    backgroundColor: colors.background,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
  },
  list: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
  },
  sectionTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 18,
    color: colors.text,
    marginBottom: spacing.md,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
  },
  sessionLeft: {
    flex: 1,
  },
  sessionDate: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.primary,
    marginBottom: 2,
  },
  sessionTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.text,
  },
  sessionPlace: {
    marginTop: 2,
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
  },
  sessionRight: {
    alignItems: 'flex-end',
    marginLeft: 12,
  },
  attendCount: {
    fontFamily: fonts.display,
    fontSize: 28,
    color: colors.primary,
    lineHeight: 30,
  },
  attendLabel: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
  },
  pressed: {
    opacity: 0.7,
  },
  emptyBox: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  emptyText: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textSecondary,
  },
  emptyAction: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 48,
    alignItems: 'center',
  },
  emptyAddBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
  },
  emptyAddText: {
    fontFamily: fonts.bodyBold,
    color: colors.white,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: spacing.lg,
    maxHeight: '92%',
  },
  modalTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 18,
    color: colors.text,
  },
  modalHint: {
    marginTop: 4,
    marginBottom: spacing.md,
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
  },
  fieldLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textSecondary,
    marginBottom: 6,
  },
  dateSelected: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.primary,
    marginBottom: spacing.sm,
  },
  fieldSpaced: {
    marginTop: 12,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
    fontSize: 16,
    fontFamily: fonts.body,
    color: colors.text,
    backgroundColor: colors.background,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  cancelText: {
    fontFamily: fonts.bodyMedium,
    color: colors.textSecondary,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 12,
    minWidth: 88,
    alignItems: 'center',
  },
  saveText: {
    fontFamily: fonts.bodyBold,
    color: colors.white,
  },
  disabled: {
    opacity: 0.6,
  },
  checkHeader: {
    backgroundColor: colors.court,
    paddingHorizontal: spacing.lg,
    paddingBottom: 20,
  },
  backBtn: {
    alignSelf: 'flex-start',
    marginBottom: 10,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as object) : null),
  },
  backText: {
    fontFamily: fonts.bodyMedium,
    color: colors.lime,
    fontSize: 14,
  },
  checkDate: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.lime,
  },
  checkTitle: {
    marginTop: 2,
    fontFamily: fonts.bodyBold,
    fontSize: 24,
    color: colors.textOnDark,
  },
  checkPlace: {
    marginTop: 2,
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.textOnDarkMuted,
  },
  checkSummary: {
    marginTop: 14,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: 'rgba(184, 224, 106, 0.35)',
  },
  checkSummaryValue: {
    fontFamily: fonts.display,
    fontSize: 26,
    color: colors.lime,
    lineHeight: 28,
  },
  checkSummaryLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textOnDark,
  },
  checkSummarySep: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textOnDarkMuted,
    marginHorizontal: 2,
  },
  segment: {
    marginTop: 16,
    flexDirection: 'row',
    backgroundColor: 'rgba(0,0,0,0.2)',
    borderRadius: 12,
    padding: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  segmentBtnOn: {
    backgroundColor: colors.lime,
  },
  segmentText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.textOnDarkMuted,
  },
  segmentTextOn: {
    color: colors.court,
    fontFamily: fonts.bodyBold,
  },
  matchToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  matchCount: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.textSecondary,
  },
  matchAddBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  matchAddText: {
    fontFamily: fonts.bodyBold,
    fontSize: 13,
    color: colors.white,
  },
  matchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
  },
  matchTeams: {
    flex: 1,
  },
  matchTeamLine: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textSecondary,
  },
  matchWinner: {
    fontFamily: fonts.bodyBold,
    color: colors.text,
  },
  matchVs: {
    marginVertical: 2,
    fontFamily: fonts.bodyMedium,
    fontSize: 11,
    color: colors.textSecondary,
  },
  matchRight: {
    alignItems: 'flex-end',
    marginLeft: 12,
  },
  matchScore: {
    fontFamily: fonts.display,
    fontSize: 28,
    color: colors.primary,
    lineHeight: 30,
  },
  matchActions: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  matchEdit: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.primary,
  },
  matchDelete: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.danger,
  },
  matchWarn: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.danger,
    marginBottom: spacing.md,
  },
  teamRow: {
    flexDirection: 'row',
    gap: 8,
  },
  playerPick: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: colors.background,
  },
  playerPickFilled: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  playerPickLabel: {
    fontFamily: fonts.body,
    fontSize: 11,
    color: colors.textSecondary,
    marginBottom: 2,
    textAlign: 'center',
  },
  playerPickText: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.text,
    textAlign: 'center',
  },
  pickerSheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    height: '78%',
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 4,
  },
  pickerList: {
    flex: 1,
  },
  pickerListEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  pickerRowCurrent: {
    backgroundColor: colors.primarySoft,
    marginHorizontal: -8,
    paddingHorizontal: 8,
    borderRadius: 12,
  },
  pickerRowDisabled: {
    opacity: 0.45,
  },
  pickerAvatar: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  pickerAvatarText: {
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    color: colors.primary,
  },
  pickerName: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.text,
  },
  checkboxMarkOn: {
    fontFamily: fonts.bodyBold,
    fontSize: 18,
    color: colors.primary,
  },
  searchResultHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  tabPanel: {
    flex: 1,
  },
  flexList: {
    flex: 1,
  },
  scoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  scoreInput: {
    flex: 1,
    textAlign: 'center',
  },
  scoreColon: {
    fontFamily: fonts.bodyBold,
    fontSize: 20,
    color: colors.text,
  },
  checkBody: {
    flex: 1,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingHorizontal: 14,
    marginBottom: spacing.md,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: fonts.body,
    color: colors.text,
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null),
  },
  clearText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.primary,
    paddingLeft: 8,
  },
  attendanceSummaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  attendanceSummaryText: {
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    color: colors.text,
  },
  attendanceTapHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
  },
  attendanceReadonlyHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  filterChipOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  filterChipText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textSecondary,
  },
  filterChipTextOn: {
    color: colors.primary,
  },
  attendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  attendRowOn: {
    backgroundColor: 'rgba(22, 138, 90, 0.06)',
    marginHorizontal: -4,
    paddingHorizontal: 8,
    borderRadius: 12,
  },
  attendRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  attendName: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.text,
    flexShrink: 1,
  },
  attendNameOn: {
    color: colors.court,
  },
  attendGrade: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
  },
  attendToggle: {
    minWidth: 58,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    alignItems: 'center',
  },
  attendToggleOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  attendToggleText: {
    fontFamily: fonts.bodyBold,
    fontSize: 13,
    color: colors.textSecondary,
  },
  attendToggleTextOn: {
    color: colors.white,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  avatarChecked: {
    backgroundColor: colors.primary,
  },
  avatarText: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.primary,
  },
  avatarTextChecked: {
    color: colors.white,
  },
  memberInfo: {
    flex: 1,
  },
  memberName: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.text,
  },
  memberMeta: {
    marginTop: 2,
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textSecondary,
    minHeight: 16,
  },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  checkboxOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  checkboxMark: {
    color: colors.white,
    fontFamily: fonts.bodyBold,
    fontSize: 14,
  },
  inventoryHint: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.textSecondary,
    marginBottom: spacing.md,
    lineHeight: 18,
  },
  inventoryRow: {
    marginBottom: spacing.md,
  },
  inventoryRowLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textSecondary,
    marginBottom: 6,
  },
  inventoryQtyGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inventoryQtyInput: {
    width: 72,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 10,
    fontFamily: fonts.body,
    fontSize: 15,
    color: colors.text,
    textAlign: 'center',
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null),
  },
  inventoryUnit: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.text,
  },
  inventoryCurrentBox: {
    borderWidth: 1,
    borderColor: 'rgba(22, 138, 90, 0.25)',
    backgroundColor: colors.primarySoft,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: spacing.md,
  },
  inventoryCurrentLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.primary,
    marginBottom: 4,
  },
  inventoryCurrentValue: {
    fontFamily: fonts.bodyBold,
    fontSize: 20,
    color: colors.court,
  },
  inventoryFieldLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textSecondary,
    marginBottom: 6,
  },
  dutyPickFull: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 14,
    marginBottom: spacing.sm,
  },
  dutyPickFilled: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  dutyPickText: {
    flex: 1,
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    color: colors.text,
  },
  dutyPickCount: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textSecondary,
  },
  dutyClearWrap: {
    alignSelf: 'flex-start',
    marginBottom: spacing.md,
  },
  dutyClearText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.primary,
  },
  inventoryTextArea: {
    minHeight: 100,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.text,
    marginBottom: spacing.md,
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null),
  },
  inventoryReadonly: {
    backgroundColor: colors.background,
    color: colors.textSecondary,
  },
  inventorySaveBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.lime,
    borderRadius: 14,
    paddingVertical: 14,
  },
  inventorySaveDisabled: {
    opacity: 0.7,
  },
  inventorySaveText: {
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    color: colors.court,
  },
});
