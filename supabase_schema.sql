-- ==========================================
-- SUPABASE POSTGRESQL SCHEMA FOR LICENSING & RESELLER GATEWAY
-- Run this script in the Supabase SQL Editor
-- ==========================================

-- 1. Create Profiles Table (Admins & Resellers)
CREATE TABLE public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'reseller')),
    key_quota INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Enable RLS on Profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- 2. Create Licenses Table
CREATE TABLE public.licenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    license_key TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    max_devices INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
    description TEXT,
    created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Enable RLS on Licenses
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;

-- Index for fast license key lookups
CREATE INDEX idx_licenses_key ON public.licenses(license_key);

-- 3. Create Devices Table (Hardware Fingerprints)
CREATE TABLE public.devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    license_id UUID NOT NULL REFERENCES public.licenses(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    registered_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    last_seen TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    UNIQUE (license_id, fingerprint)
);

-- Enable RLS on Devices
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;

-- ==========================================
-- ROW LEVEL SECURITY (RLS) POLICIES
-- ==========================================

-- Profiles Policies
CREATE POLICY "Admins can view and edit all profiles"
    ON public.profiles FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE public.profiles.id = auth.uid() AND role = 'admin'
        )
    );

CREATE POLICY "Users can view their own profile"
    ON public.profiles FOR SELECT
    USING (auth.uid() = id);

-- Licenses Policies
CREATE POLICY "Admins can manage all licenses"
    ON public.licenses FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE public.profiles.id = auth.uid() AND role = 'admin'
        )
    );

CREATE POLICY "Resellers can manage their own licenses"
    ON public.licenses FOR ALL
    USING (created_by = auth.uid());

-- Devices Policies
CREATE POLICY "Admins can manage all devices"
    ON public.devices FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE public.profiles.id = auth.uid() AND role = 'admin'
        )
    );

CREATE POLICY "Resellers can view/delete devices belonging to their licenses"
    ON public.devices FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.licenses
            WHERE public.licenses.id = public.devices.license_id 
              AND public.licenses.created_by = auth.uid()
        )
    );

-- Public Policy for verification checks (used by the edge verification logic)
CREATE POLICY "Public read for license verification"
    ON public.licenses FOR SELECT
    USING (true);

CREATE POLICY "Public insert/read for device registrations"
    ON public.devices FOR ALL
    USING (true);

-- ==========================================
-- DATABASE TRIGGERS & PROCEDURES
-- ==========================================

-- Trigger to automatically create a profile when a user signs up (via Supabase Auth)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO public.profiles (id, email, role, key_quota)
    VALUES (
        new.id,
        new.email,
        -- Default first signup to admin, others to reseller (or manually configured)
        CASE 
            WHEN NOT EXISTS (SELECT 1 FROM public.profiles) THEN 'admin'
            ELSE 'reseller'
        END,
        CASE 
            WHEN NOT EXISTS (SELECT 1 FROM public.profiles) THEN 0
            ELSE 10 -- Default key quota for new resellers
        END
    );
    RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Procedure to generate a license key securely, checking reseller quota
CREATE OR REPLACE FUNCTION public.generate_license_key(
    p_max_devices INTEGER,
    p_expires_at TIMESTAMP WITH TIME ZONE,
    p_description TEXT DEFAULT NULL
)
RETURNS TEXT AS $$
DECLARE
    v_role TEXT;
    v_quota INTEGER;
    v_new_key TEXT;
    v_uuid UUID;
BEGIN
    -- 1. Identify caller role and quota
    SELECT role, key_quota INTO v_role, v_quota
    FROM public.profiles
    WHERE id = auth.uid();

    -- 2. If caller is reseller, verify quota > 0
    IF v_role = 'reseller' THEN
        IF v_quota <= 0 THEN
            RAISE EXCEPTION 'Quota exceeded. You have no remaining license keys available to generate.';
        END IF;
        
        -- Decrement quota
        UPDATE public.profiles
        SET key_quota = key_quota - 1
        WHERE id = auth.uid();
    END IF;

    -- 3. Generate a unique key GAP-XXXX-XXXX-XXXX
    v_new_key := 'GAP-' || 
                 upper(substring(md5(random()::text) from 1 for 4)) || '-' ||
                 upper(substring(md5(random()::text) from 5 for 4)) || '-' ||
                 upper(substring(md5(random()::text) from 9 for 4));

    -- 4. Insert license key
    INSERT INTO public.licenses (license_key, expires_at, max_devices, created_by, description)
    VALUES (v_new_key, p_expires_at, p_max_devices, auth.uid(), p_description);

    RETURN v_new_key;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
