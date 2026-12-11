import {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  orderBy,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { Order, OrderStatus } from '../types';
import { normalizeOrder } from '../orderStatus';

const ORDERS_COLLECTION = 'orders';

export async function createOrderInFirestore(order: Order): Promise<void> {
  if (!db) return;
  const cleanOrder = JSON.parse(JSON.stringify(order));
  await setDoc(doc(db, ORDERS_COLLECTION, order.id), cleanOrder);
}

export async function updateOrderStatusInFirestore(
  orderId: string,
  status: OrderStatus,
  extra?: Partial<Order>
): Promise<void> {
  if (!db) return;
  const cleanExtra = extra ? JSON.parse(JSON.stringify(extra)) : {};
  await updateDoc(doc(db, ORDERS_COLLECTION, orderId), {
    status,
    ...cleanExtra,
  });
}

export async function deleteOrderFromFirestore(orderId: string): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(db, ORDERS_COLLECTION, orderId));
}

export function subscribeAllOrders(
  onData: (orders: Order[]) => void,
  onError?: (err: unknown) => void
) {
  if (!db) return () => {};
  const q = query(collection(db, ORDERS_COLLECTION), orderBy('createdAtTimestamp', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs.map((d) => normalizeOrder(d.data() as Order));
      onData(list);
    },
    onError
  );
}

export function subscribeGuestOrders(
  guestId: string,
  onData: (orders: Order[]) => void,
  onError?: (err: unknown) => void
) {
  if (!db) return () => {};
  const q = query(
    collection(db, ORDERS_COLLECTION),
    where('customer.guestId', '==', guestId)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs
        .map((d) => normalizeOrder(d.data() as Order))
        .sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
      onData(list);
    },
    onError
  );
}
