import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAuth, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, linkWithPopup, GithubAuthProvider, createUserWithEmailAndPassword, deleteUser, updatePassword, signOut, onAuthStateChanged, EmailAuthProvider, reauthenticateWithCredential } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, getDocs, doc, getDoc, setDoc, updateDoc, serverTimestamp, query, where, writeBatch, arrayUnion } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCHRxj8hJwpPcwFBW8p-CCBvGzOlJpyfGc",
  authDomain: "klasora-school.firebaseapp.com",
  projectId: "klasora-school",
  storageBucket: "klasora-school.firebasestorage.app",
  messagingSenderId: "274741090812",
  appId: "1:274741090812:web:77ce9fdfb32f42d0383a79"
};
const app = initializeApp(firebaseConfig, "klasoraSchoolSystem");
const auth = getAuth(app);
// Second app instance: creates staff logins without signing the school administrator out.
const authProv = getAuth(initializeApp(firebaseConfig, "klasoraProvisioning"));
// Unsent entries are kept on the phone and delivered when the connection returns (falls back to the plain database if the browser blocks storage).
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch (e) { db = getFirestore(app); }
const norm = v => String(v || "").trim().toUpperCase();

// ---- Subscription checks ----
// The real enforcement lives in firestore.rules (it uses the SERVER clock). The checks below only decide
// which message to show, and they ask the server itself rather than trusting the device's date.
const MSG_EXPIRED = "Your school's Klasora subscription has expired. Please contact the Klasora administrator for renewal.";
const MSG_INACTIVE = "This school's Klasora subscription is not active. Please contact the Klasora administrator.";
let lastInactiveMessage = "";
const tsMs = v => (v && typeof v.toMillis === "function") ? v.toMillis() : null;

// Reads schools/{id}/meta/ping. The rules allow it only for members of a school whose subscription is valid.
async function serverAllowsSchool(schoolId) {
  try { await getDoc(doc(db, "schools", schoolId, "meta", "ping")); return true; }
  catch (e) { return !(e && e.code === "permission-denied"); }   // network trouble must not lock anybody out
}

// Returns "" when the school may use Klasora, otherwise the message to show.
async function subscriptionProblem(schoolId, school) {
  const exp = tsMs(school.subscriptionExpiresAt);
  const expired = exp !== null && exp <= Date.now();
  if (String(school.status || "").toLowerCase() !== "active") return expired ? MSG_EXPIRED : MSG_INACTIVE;
  if (await serverAllowsSchool(schoolId)) return "";
  return expired ? MSG_EXPIRED : MSG_INACTIVE;
}

// Loads the signed-in user's profile (role, school) and checks the school's subscription is active.
async function loadProfile(user) {
  const p = await getDoc(doc(db, "users", user.uid));
  if (!p.exists()) throw new Error("This account is not linked to a school. Contact your school administrator.");
  const profile = p.data();
  if (profile.disabled === true) throw new Error("This account has been deactivated. Please contact your school administrator.");
  const s = await getDoc(doc(db, "schools", profile.schoolId));
  if (!s.exists()) throw new Error("School record not found. Contact Klasora support.");
  const school = s.data();
  const problem = await subscriptionProblem(profile.schoolId, school);
  if (problem) { lastInactiveMessage = problem; throw new Error(problem); }
  return { user, profile, school, schoolId: profile.schoolId };
}

async function signIn(email, password, schoolCode) {
  const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  try {
    const r = await loadProfile(cred.user);
    if (schoolCode && norm(schoolCode) !== norm(r.schoolId)) throw new Error("The school code does not match this account.");
    return r;
  } catch (e) {
    await signOut(auth);
    throw e;
  }
}

async function signInWithGithub(schoolCode) {
  const cred = await signInWithPopup(auth, new GithubAuthProvider());
  try {
    const r = await loadProfile(cred.user);
    if (schoolCode && norm(schoolCode) !== norm(r.schoolId)) throw new Error("The school code does not match this account.");
    return r;
  } catch (e) {
    await signOut(auth);
    throw e;
  }
}

function hasGithubLinked() {
  return !!auth.currentUser && auth.currentUser.providerData.some(provider => provider.providerId === "github.com");
}

async function linkGithub() {
  const user = auth.currentUser;
  if (!user) throw new Error("Your session has expired. Sign in again.");
  if (user.providerData.some(provider => provider.providerId === "github.com")) return;
  await linkWithPopup(user, new GithubAuthProvider());
}

// Resolves to the signed-in session (or null) once Firebase has checked for a saved login.
function restore() {
  return new Promise(resolve => {
    const off = onAuthStateChanged(auth, async user => {
      off();
      if (!user) return resolve(null);
      try { resolve(await loadProfile(user)); }
      catch (e) { await signOut(auth); resolve(null); }
    });
  });
}

async function changePassword(currentPassword, newPassword) {
  const user = auth.currentUser;
  if (!user) throw new Error("Your session has expired. Sign in again.");
  if (currentPassword) {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
  }
  await updatePassword(user, newPassword);
  try { await updateDoc(doc(db, "users", user.uid), { mustChangePassword: false, lastLoginAt: serverTimestamp() }); } catch (e) {}
}

async function loadSchoolStudents(schoolId) {
  if (!auth.currentUser || !schoolId) throw new Error("Sign in to a school before loading student records.");
  const snap = await getDocs(collection(db, "schools", schoolId, "students"));
  return snap.docs.map(item => ({ id: item.id, ...item.data() }));
}

async function createSchoolStudent(schoolId, student) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  if (!student || !student.adm || !student.name) throw new Error("Student admission details are incomplete.");
  const documentId = String(student.adm).trim().replaceAll("/", "_");
  const record = {
    name: String(student.name).trim(),
    adm: String(student.adm).trim().toUpperCase(),
    cls: String(student.cls || ""),
    gender: String(student.gender || ""),
    dob: String(student.dob || ""),
    parent: String(student.parent || ""),
    relation: String(student.relation || "Guardian"),
    phone: String(student.phone || ""),
    status: "Active",
    createdAt: serverTimestamp(),
    createdBy: user.uid
  };
  await setDoc(doc(db, "schools", schoolId, "students", documentId), record);
  return { ...record, id: documentId, date: new Date().toISOString().slice(0, 10) };
}

// Loads only the students this user's role is allowed to see (matches the Firestore rules).
async function loadStudents(r) {
  const col = collection(db, "schools", r.schoolId, "students");
  const role = r.profile.role;
  let docs = [];
  if (role === "admin" || role === "accountant") {
    docs = (await getDocs(col)).docs;
  } else if (role === "teacher") {
    const parts = await Promise.all((r.profile.classes || []).map(c => getDocs(query(col, where("cls", "==", c)))));
    docs = parts.flatMap(p => p.docs);
  } else if (role === "parent") {
    const snaps = await Promise.all((r.profile.children || []).map(id => getDoc(doc(col, id))));
    docs = snaps.filter(s => s.exists());
  }
  return docs.map(d => ({ id: d.id, ...d.data() }));
}

async function saveStudents(schoolId, list) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    list.slice(i, i + 400).forEach(s => {
      const adm = String(s.adm).trim().toUpperCase();
      batch.set(doc(db, "schools", schoolId, "students", adm.replaceAll("/", "_")), {
        name: String(s.name).trim(), adm, cls: String(s.cls || ""), gender: String(s.gender || ""),
        dob: String(s.dob || ""), parent: String(s.parent || ""), relation: String(s.relation || "Guardian"),
        phone: String(s.phone || ""), status: s.status || "Active", createdAt: serverTimestamp(), createdBy: user.uid
      });
    });
    await batch.commit();
  }
}

// School administrator creates a login (teacher, accountant or parent) for their own school.
async function createUserAccount(schoolId, u) {
  const admin = auth.currentUser;
  if (!admin || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  const email = String(u.email).trim().toLowerCase();
  const cred = await createUserWithEmailAndPassword(authProv, email, u.password);
  const uid = cred.user.uid;
  try {
    await setDoc(doc(db, "users", uid), {
      role: u.role, schoolId, name: u.name, email,
      classes: u.classes || [], children: u.children || [], linkPhone: u.linkPhone || "",
      mustChangePassword: true, createdAt: serverTimestamp(), createdBy: admin.uid
    });
  } catch (e) {
    try { await deleteUser(authProv.currentUser); } catch (_e) {}   // do not leave a login without a profile
    throw e;
  }
  await signOut(authProv);
  return uid;
}

// Adds learners to an existing parent's profile (e.g. a new brother or sister is admitted).
async function linkChildren(uid, ids) {
  await updateDoc(doc(db, "users", uid), { children: arrayUnion(...ids) });
}

// True while this account and its school's subscription are still active (used to end sessions after an expiry or suspension).
async function stillActive(schoolId) {
  const user = auth.currentUser;
  if (!user) return false;
  try {
    const p = await getDoc(doc(db, "users", user.uid));
    if (!p.exists() || p.data().disabled === true) { lastInactiveMessage = "Your account is no longer active. Please contact your school administrator."; return false; }
    const s = await getDoc(doc(db, "schools", schoolId));
    if (!s.exists()) { lastInactiveMessage = MSG_INACTIVE; return false; }
    const problem = await subscriptionProblem(schoolId, s.data());
    if (problem) { lastInactiveMessage = problem; return false; }
    return true;
  } catch (e) { return true; }   // a network error must not sign anybody out
}

async function setUserDisabled(uid, disabled) {
  await updateDoc(doc(db, "users", uid), { disabled: !!disabled });
}

async function listSchoolUsers(schoolId) {
  const snap = await getDocs(query(collection(db, "users"), where("schoolId", "==", schoolId)));
  return snap.docs.map(d => ({ uid: d.id, ...d.data() }));
}

// Attendance: one document per learner per month  ->  { studentId, adm, cls, month: "2026-11", marks: { "18": "P" } }
async function loadAttendance(r) {
  const col = collection(db, "schools", r.schoolId, "attendance");
  const role = r.profile.role, year = String(new Date().getFullYear());
  let docs = [];
  if (role === "admin") {
    docs = (await getDocs(query(col, where("month", ">=", year + "-01")))).docs;
  } else if (role === "teacher") {
    const parts = await Promise.all((r.profile.classes || []).map(c => getDocs(query(col, where("cls", "==", c)))));
    docs = parts.flatMap(p => p.docs);
  } else if (role === "parent") {
    const parts = await Promise.all((r.profile.children || []).map(id => getDocs(query(col, where("studentId", "==", id)))));
    docs = parts.flatMap(p => p.docs);
  }
  return docs.map(d => d.data()).filter(x => String(x.month || "") >= year + "-01");
}

async function saveAttendance(schoolId, entries) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  for (let i = 0; i < entries.length; i += 400) {
    const batch = writeBatch(db);
    entries.slice(i, i + 400).forEach(e => {
      const sid = String(e.adm).trim().toUpperCase().replaceAll("/", "_");
      batch.set(doc(db, "schools", schoolId, "attendance", sid + "_" + e.month), {
        studentId: sid, adm: String(e.adm).toUpperCase(), cls: String(e.cls || ""), month: e.month,
        marks: e.marks || {}, updatedAt: serverTimestamp(), updatedBy: user.uid
      });
    });
    await batch.commit();
  }
}

// Exam results: one document per learner per exam -> { studentId, adm, cls, examKey: "2026-T3-END", marks, note, gen }
async function loadResults(r) {
  const col = collection(db, "schools", r.schoolId, "results");
  const role = r.profile.role;
  let docs = [];
  if (role === "admin") {
    docs = (await getDocs(col)).docs;
  } else if (role === "teacher") {
    const parts = await Promise.all((r.profile.classes || []).map(c => getDocs(query(col, where("cls", "==", c)))));
    docs = parts.flatMap(p => p.docs);
  } else if (role === "parent") {
    const parts = await Promise.all((r.profile.children || []).map(id => getDocs(query(col, where("studentId", "==", id)))));
    docs = parts.flatMap(p => p.docs);
  }
  return docs.map(d => d.data());
}

async function saveResults(schoolId, entries) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  for (let i = 0; i < entries.length; i += 400) {
    const batch = writeBatch(db);
    entries.slice(i, i + 400).forEach(e => {
      const sid = String(e.adm).trim().toUpperCase().replaceAll("/", "_");
      batch.set(doc(db, "schools", schoolId, "results", sid + "_" + e.examKey), {
        studentId: sid, adm: String(e.adm).toUpperCase(), cls: String(e.cls || ""), examKey: e.examKey,
        marks: e.marks || {}, note: e.note || null, gen: e.gen || "", updatedAt: serverTimestamp(), updatedBy: user.uid
      });
    });
    await batch.commit();
  }
}

// School-wide settings stored as small JSON documents (subjects, teacher subjects, learner subject choices)
async function loadMeta(schoolId, keys) {
  const out = {};
  const list = keys || ["config", "stusubj", "feestr", "ann", "staff", "imports", "classteachers"];
  // Read every settings document at the same time instead of one after another.
  await Promise.all(list.map(async key => {
    try {
      const s = await getDoc(doc(db, "schools", schoolId, "meta", key));
      if (s.exists()) out[key] = JSON.parse(s.data().json || "null");
    } catch (e) { if (e.code !== "permission-denied") throw e; }
  }));
  return out;
}
async function saveMeta(schoolId, key, value) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  await setDoc(doc(db, "schools", schoolId, "meta", key), { json: JSON.stringify(value), updatedAt: serverTimestamp(), updatedBy: user.uid });
}

// Payments: one document per receipt. A payment is never deleted; a reversal is flagged and kept for audit.
async function loadPayments(r) {
  const col = collection(db, "schools", r.schoolId, "payments");
  const role = r.profile.role;
  let docs = [];
  if (role === "admin" || role === "accountant") {
    docs = (await getDocs(col)).docs;
  } else if (role === "parent") {
    const parts = await Promise.all((r.profile.children || []).map(id => getDocs(query(col, where("studentId", "==", id)))));
    docs = parts.flatMap(p => p.docs);
  }
  return docs.map(d => d.data());
}

async function savePayment(schoolId, rec) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  const sid = String(rec.adm).trim().toUpperCase().replaceAll("/", "_");
  await setDoc(doc(db, "schools", schoolId, "payments", rec.id), {
    id: rec.id, rcpt: rec.rcpt, studentId: sid, adm: String(rec.adm).toUpperCase(), year: rec.year, term: rec.term,
    amount: rec.amount, method: rec.method, ref: rec.ref || "", date: rec.date, by: rec.by || "",
    reversed: false, createdAt: serverTimestamp(), createdBy: user.uid
  });
}

async function reversePayment(schoolId, id) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  await updateDoc(doc(db, "schools", schoolId, "payments", id), { reversed: true, reversedAt: serverTimestamp(), reversedBy: user.uid });
}

// Messages / notifications: addressed with tokens such as "role:teacher", "phone:0712345678", "uid:<id>"
function myTokens(r) {
  const t = ["role:" + r.profile.role, "uid:" + r.user.uid];
  if (r.profile.role === "parent" && r.profile.linkPhone) t.push("phone:" + r.profile.linkPhone);
  return t;
}
async function loadMessages(r) {
  const col = collection(db, "schools", r.schoolId, "messages");
  const parts = await Promise.all(myTokens(r).map(tok => getDocs(query(col, where("to", "array-contains", tok)))));
  const byId = {};
  parts.forEach(p => p.docs.forEach(d => { byId[d.id] = d.data(); }));
  return Object.values(byId).sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-200);
}
async function loadSentMessages(r) {
  const col = collection(db, "schools", r.schoolId, "messages");
  const s = await getDocs(query(col, where("from", "==", r.user.uid)));
  return s.docs.map(d => d.data()).sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-200);
}
async function sendMessage(schoolId, docId, m) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  await setDoc(doc(db, "schools", schoolId, "messages", docId), {
    id: m.id, to: m.to, title: m.title || "", text: m.text || "", icon: m.icon || "", date: m.date,
    act: m.act || "", actLabel: m.actLabel || "", ref: m.ref || "", key: m.key || "", from: user.uid
  });
}

// Payments reported by parents ("I have paid") for the accountant to check
async function loadPayNotes(r) {
  const col = collection(db, "schools", r.schoolId, "paynotes");
  const role = r.profile.role;
  let docs = [];
  if (role === "admin" || role === "accountant") docs = (await getDocs(col)).docs;
  else if (role === "parent") {
    const parts = await Promise.all((r.profile.children || []).map(id => getDocs(query(col, where("studentId", "==", id)))));
    docs = parts.flatMap(p => p.docs);
  }
  return docs.map(d => d.data());
}
async function savePayNote(schoolId, note) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  const sid = String(note.adm).trim().toUpperCase().replaceAll("/", "_");
  await setDoc(doc(db, "schools", schoolId, "paynotes", note.id), { ...note, studentId: sid, updatedBy: user.uid });
}

// Promotions: one document per learner per year -> { studentId, adm, name, cls (from), to, action, year, date }
async function loadPromotions(r) {
  const col = collection(db, "schools", r.schoolId, "promotions");
  const role = r.profile.role;
  let docs = [];
  if (role === "admin" || role === "accountant") {
    docs = (await getDocs(col)).docs;
  } else if (role === "teacher") {
    const qs = [];
    (r.profile.classes || []).forEach(c => { qs.push(getDocs(query(col, where("cls", "==", c)))); qs.push(getDocs(query(col, where("to", "==", c)))); });
    docs = (await Promise.all(qs)).flatMap(p => p.docs);
  } else if (role === "parent") {
    const parts = await Promise.all((r.profile.children || []).map(id => getDocs(query(col, where("studentId", "==", id)))));
    docs = parts.flatMap(p => p.docs);
  }
  const byId = {};
  docs.forEach(d => { byId[d.id] = d.data(); });
  return Object.values(byId);
}

// Saves the promotion log and moves the learners to their new class / status in one atomic batch.
async function savePromotions(schoolId, entries, updates) {
  const user = auth.currentUser;
  if (!user || !schoolId) throw new Error("Your school session has expired. Sign in again.");
  const ops = [];
  entries.forEach(e => ops.push(b => b.set(doc(db, "schools", schoolId, "promotions", e.studentId + "_" + e.year), {
    studentId: e.studentId, adm: String(e.adm).toUpperCase(), name: e.name || "", cls: e.from, to: e.to, action: e.action,
    year: e.year, date: e.date, by: user.uid
  })));
  updates.forEach(u => ops.push(b => b.update(doc(db, "schools", schoolId, "students", u.id), { cls: u.cls, status: u.status })));
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(op => op(batch));
    await batch.commit();
  }
}

// Sends a password reset link. Never reveals whether the email has an account.
async function resetPassword(email) {
  try { await sendPasswordResetEmail(auth, String(email).trim().toLowerCase()); }
  catch (e) { if (e.code === "auth/network-request-failed" || e.code === "auth/too-many-requests") throw e; }
}

const api = { resetPassword, signIn, signInWithGithub, hasGithubLinked, linkGithub, restore, changePassword, loadPromotions, savePromotions, loadMessages, loadSentMessages, sendMessage, loadPayNotes, savePayNote, loadPayments, savePayment, reversePayment, loadResults, saveResults, loadMeta, saveMeta, loadAttendance, saveAttendance, createUserAccount, setUserDisabled, stillActive, linkChildren, listSchoolUsers, loadStudents, saveStudents, loadSchoolStudents, createSchoolStudent, signOut: () => signOut(auth) };

// Everything read from the database is cleaned of markup characters before any screen can use it,
// so text typed by one user (a name, a message, a payment reference) can never run as code for another.
const clean = v => {
  if (typeof v === "string") return v.replace(/[<>]/g, "").replace(/"/g, "\u201d").replace(/`/g, "'");
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const o = {};
    Object.keys(v).forEach(k => { o[clean(k)] = clean(v[k]); });
    return o;
  }
  return v;
};
["signIn", "restore", "listSchoolUsers"].concat(Object.keys(api).filter(k => k.startsWith("load"))).forEach(k => {
  const fn = api[k];
  api[k] = async (...a) => clean(await fn(...a));
});
// The message to show after stillActive() returns false (expired / inactive subscription).
Object.defineProperty(api, "inactiveMessage", { get: () => lastInactiveMessage, enumerable: false });
window.KlasoraFirebase = api;
