-- A small copy of the old Supabase schema, with the kinds of messy data the import must handle.
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, encrypted_password text);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, name text, email text, employee_id text, mobile_number text, role text, is_approved boolean, created_at timestamptz DEFAULT now());
CREATE TABLE public.laptops (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), serial_number text, service_id text, model text, brand text, specs text, category text, status text, last_assigned_to text, purchase_date date, scrapped_by text, scrapped_at timestamptz, registered_by text, created_at timestamptz DEFAULT now());
CREATE TABLE public.laptop_requests (id text PRIMARY KEY, employee_id text, employee_name text, employee_email text, type text, reason text, status text, requested_at timestamptz DEFAULT now(), approved_by text, assigned_laptop_id uuid, assigned_at timestamptz, return_date date, return_approved_by text, actual_return_date timestamptz, replacement_service_id text);
CREATE TABLE public.laptop_edit_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), laptop_id uuid, proposed_by text, requested_at timestamptz DEFAULT now(), old_values jsonb, new_values jsonb, status text, reviewed_by text, reviewed_at timestamptz, rejection_reason text);

INSERT INTO auth.users VALUES
  ('11111111-1111-1111-1111-111111111111', 'boss@corp.test', '__BCRYPT__'),
  ('22222222-2222-2222-2222-222222222222', 'admin@corp.test', '__BCRYPT__');
INSERT INTO public.profiles VALUES
  ('11111111-1111-1111-1111-111111111111', 'Bea Boss', 'Boss@Corp.test', 'B1', '9876543210', 'ROOT', true, '2025-01-01'),
  ('22222222-2222-2222-2222-222222222222', 'Andy Admin', 'admin@corp.test', 'A1', NULL, 'USER', false, '2025-01-02'),
  ('33333333-3333-3333-3333-333333333333', 'No Password', 'nopass@corp.test', 'A2', NULL, 'ADMIN', true, '2025-01-03');

INSERT INTO public.laptops (id, serial_number, service_id, model, brand, specs, category, status, last_assigned_to, purchase_date, scrapped_by, scrapped_at, registered_by, created_at) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'SER-1', 'TAG-1', 'Latitude', 'Dell', 'i5', 'Laptop', 'ASSIGNED', 'E1', '2024-01-01', NULL, NULL, 'Bea Boss', '2025-02-01'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'ser-1', 'TAG-2', 'Latitude', 'Dell', 'i5', 'Laptop', 'AVAILABLE', NULL, NULL, NULL, NULL, NULL, '2025-02-02'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'SER-3', 'TAG-3', 'M1', 'Logi', '', 'mouse', 'SCRAP', 'E9', NULL, 'Bea Boss', NULL, NULL, '2025-02-03'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'SER-4', 'TAG-4', 'X', 'HP', '', 'Toaster', 'AVAILABLE', NULL, NULL, NULL, NULL, NULL, '2025-02-04');

INSERT INTO public.laptop_requests (id, employee_id, employee_name, employee_email, type, reason, status, requested_at, approved_by, assigned_laptop_id, assigned_at) VALUES
  ('REQ-1001', 'E1', 'Eve One', 'eve@corp.test', 'PERMANENT', 'New joiner', 'ASSIGNED', '2025-03-01', 'Bea Boss', 'aaaaaaaa-0000-0000-0000-000000000001', '2025-03-02'),
  ('REQ-1002', 'E2', 'Ed Two', NULL, 'TEMPORARY', 'Trip', 'ASSIGNED', '2025-03-03', 'Bea Boss', 'aaaaaaaa-0000-0000-0000-000000000002', '2025-03-04'),
  ('REQ-1003', 'E3', 'Em Three', NULL, 'PERMANENT', 'x', 'ASSIGNED', '2025-03-05', NULL, NULL, NULL),
  ('REQ-1004', 'E9', 'Old Loan', NULL, 'PERMANENT', 'x', 'ASSIGNED', '2025-01-05', NULL, 'aaaaaaaa-0000-0000-0000-000000000003', '2025-01-06');

INSERT INTO public.laptop_edit_requests (laptop_id, proposed_by, old_values, new_values, status) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Andy Admin', '{"brand":"Dell","specs":"i5"}', '{"brand":"Dell","specs":"i7","status":"SCRAP"}', 'PENDING');
