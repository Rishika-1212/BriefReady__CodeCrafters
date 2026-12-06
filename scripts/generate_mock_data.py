#!/usr/bin/env python3
"""
generate_mock_data.py - deterministic mock dataset for BriefReady v2.

    python scripts/generate_mock_data.py                 # writes supabase/seed.sql
    python scripts/generate_mock_data.py --check         # exit 1 if seed.sql is stale
    python scripts/generate_mock_data.py --no-embeddings # ~1.5 MB smaller

Determinism
-----------
* `random.seed(42)` is called at the start of build_dataset(); every random choice
  comes from that PRNG in a fixed order. IDs are uuid5 of stable keys.
* Nothing reads the wall clock. All timestamps are rendered as `now() - interval ...`
  (or `current_date +/- n`), so the *file* is byte-identical on every run while the
  *data* stays fresh relative to the day you load it (an "inactive for 180 days"
  freelancer is inactive for 180 days whenever you seed).
* Synthetic embeddings are hash-seeded per token (random.Random(str)), not from a
  real model. Replace them with real 768-d embeddings in production.

What it generates (all FK-consistent; see validate_dataset)
-----------------------------------------------------------
200 freelancers (Mumbai / MMR students and early-career) over MERN, Django, Flutter,
Figma, Shopify, WordPress; 600 past_projects; 40 clients; ~770 completed platform projects
(ticket -> proposals -> server -> reviews, some with deliverable milestones) plus 12 active
servers with deliverable-linked milestones; 24 open tickets; drafts and cancelled tickets.

Ranking edge cases (explicit personas, listed in the seed.sql header)
---------------------------------------------------------------------
1. bayesian_trap          one 5.0 review  vs  forty reviews averaging exactly 4.8
2. new_freelancer         0 reviews, full skill match (reserved top-10 slots)
3. filtered_out           unavailable / rate far above budget
4. relevance_beats_rating 4.3 Flutter dev vs 4.9 WordPress dev on a Flutter query
5. inactive_penalty       strong profile, last_active_at = 180 days ago

Note: reviews.rating is an INTEGER 1..5, so "forty 4.8 reviews" is encoded as forty
integer reviews (32 x 5, 8 x 4) whose mean is exactly 4.8.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

SEED = 42
NAMESPACE = uuid.UUID("5f0c2b1e-8d3a-4a7e-9b61-0c1d2e3f4a5b")
N_FREELANCERS = 200
N_CLIENTS = 40
N_PAST_PROJECTS = 600
N_ACTIVE_SERVERS = 12
N_GENERAL_OPEN_TICKETS = 19
N_DRAFT_TICKETS = 6
N_CANCELLED_TICKETS = 3
EMBED_DIM = 768
INSTANCE_ID = "00000000-0000-0000-0000-000000000000"
HOURS_PER_DAY = 24


def uid(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, key))


# =========================================================================== #
# Static vocabulary
# =========================================================================== #
FIRST_M = ["Aarav", "Aditya", "Akash", "Aniket", "Arjun", "Atharv", "Chinmay", "Deepak", "Dhruv", "Gaurav",
           "Harsh", "Hrishikesh", "Ishaan", "Jay", "Kunal", "Mihir", "Nikhil", "Omkar", "Pranav", "Prathamesh",
           "Rahul", "Rohan", "Sahil", "Samarth", "Sanket", "Shreyas", "Siddharth", "Soham", "Tejas", "Utkarsh",
           "Varun", "Vedant", "Vihaan", "Yash", "Yogesh", "Zaid", "Aaryan", "Amey", "Rushikesh", "Tanmay",
           "Faisal", "Imran", "Karan", "Manish", "Nitin", "Pratik", "Rajat", "Sameer", "Tushar", "Viraj"]
FIRST_F = ["Aanya", "Aditi", "Aishwarya", "Anjali", "Apoorva", "Bhakti", "Chaitali", "Diya", "Gayatri", "Isha",
           "Janhavi", "Kavya", "Kiran", "Mansi", "Meera", "Neha", "Nidhi", "Ojasvi", "Pooja", "Prachi",
           "Priya", "Radhika", "Riya", "Sakshi", "Sanika", "Shruti", "Sneha", "Tanvi", "Trisha", "Vaishnavi",
           "Yashashree", "Zoya", "Ritika", "Simran", "Aarti", "Dhanashree", "Ankita", "Pallavi", "Rutuja",
           "Shreya", "Swara", "Madhuri", "Prerna", "Sayali", "Komal", "Farah", "Nisha", "Payal", "Rashi", "Gauri"]
SURNAMES = ["Deshmukh", "Patil", "Joshi", "Kulkarni", "Shinde", "Pawar", "More", "Jadhav", "Gaikwad", "Sawant",
            "Kadam", "Bhosale", "Naik", "Mhatre", "Parab", "Salvi", "Chavan", "Desai", "Gokhale", "Apte",
            "Sharma", "Mehta", "Shah", "Gupta", "Iyer", "Nair", "Menon", "Reddy", "Khan", "Shaikh",
            "Ansari", "Siddiqui", "Fernandes", "Pereira", "Rodrigues", "Kamble", "Waghmare", "Thakur", "Singh",
            "Yadav", "Mishra", "Tiwari", "Agarwal", "Bhatt", "Dalvi", "Wagh", "Ghadge", "Kale", "Lad", "Rane",
            "Sutar", "Tambe", "Raut", "Mane", "Phadke", "Karve", "Kothari", "Jain", "Solanki", "Pandey"]

LOCALITIES = ["Thane", "Kalyan", "Dombivli", "Navi Mumbai", "Vashi", "Borivali", "Malad", "Andheri", "Ghatkopar",
              "Mulund", "Powai", "Dadar", "Bandra", "Vile Parle", "Chembur", "Panvel", "Vasai", "Virar", "Bhandup",
              "Goregaon", "Kandivali", "Airoli"]
DEGREES = ["B.E. (IT)", "B.E. (Computer)", "B.Sc. (IT)", "BCA", "B.Tech (CS)", "Diploma (Computer Engg.)",
           "B.Voc (Software Dev)", "B.Des"]
LANGS = ["Hindi, Marathi and English", "Hindi and English", "English, Hindi and Gujarati",
         "Marathi, Hindi and English", "English and Hindi", "Hindi, English and Konkani"]

TRACKS: Dict[str, Dict[str, Any]] = {
    "MERN": {"label": "MERN stack developer", "weight": 28,
             "core": ["React", "Node.js", "Express", "MongoDB"],
             "extra": ["TypeScript", "Redux", "Next.js", "Tailwind CSS", "REST APIs", "JWT Auth", "Socket.IO",
                       "Docker", "GraphQL", "Stripe"]},
    "Django": {"label": "Django developer", "weight": 17,
               "core": ["Python", "Django", "PostgreSQL"],
               "extra": ["Django REST Framework", "Celery", "Redis", "Docker", "AWS", "Pandas", "REST APIs",
                         "Unit Testing", "Tailwind CSS"]},
    "Flutter": {"label": "Flutter developer", "weight": 17,
                "core": ["Flutter", "Dart", "Firebase"],
                "extra": ["Riverpod", "Bloc", "REST APIs", "UPI Integration", "Google Maps API", "Push Notifications",
                          "SQLite", "GetX", "Figma"]},
    "Figma": {"label": "UI/UX designer", "weight": 13,
              "core": ["Figma", "UI Design", "Prototyping"],
              "extra": ["UX Research", "Design Systems", "Wireframing", "Illustration", "Mobile App Design",
                        "Branding", "Adobe Illustrator", "User Testing", "Landing Page Design", "Framer"]},
    "Shopify": {"label": "Shopify developer", "weight": 12,
                "core": ["Shopify", "Liquid", "Theme Customization"],
                "extra": ["Shopify Apps", "Conversion Optimization", "Payment Gateways", "Klaviyo",
                          "Product Catalog Setup", "SEO", "JavaScript", "UPI Integration", "Figma"]},
    "WordPress": {"label": "WordPress developer", "weight": 13,
                  "core": ["WordPress", "WooCommerce", "PHP"],
                  "extra": ["Elementor", "Custom Plugins", "ACF", "SEO", "Page Speed Optimization", "MySQL",
                            "Payment Gateways", "Gutenberg", "JavaScript", "Figma"]},
}
TRACK_PRICE_FACTOR = {"MERN": 1.1, "Django": 1.2, "Flutter": 1.3, "Figma": 0.6, "Shopify": 0.8, "WordPress": 0.7}

ALL_CATS = ("retail", "food", "fitness", "education", "health", "services", "logistics")

# (name without article, locality, categories)
BUSINESSES: List[Tuple[str, str, Tuple[str, ...]]] = [
    ("stationery wholesaler", "Dadar", ("retail",)),
    ("cloud kitchen", "Thane", ("food",)),
    ("boutique", "Bandra", ("retail",)),
    ("gym", "Andheri", ("fitness",)),
    ("coaching institute", "Kalyan", ("education",)),
    ("diagnostic lab", "Mulund", ("health",)),
    ("real-estate broker", "Navi Mumbai", ("services",)),
    ("bakery", "Vile Parle", ("food", "retail")),
    ("jewellery store", "Zaveri Bazaar", ("retail",)),
    ("education NGO", "Govandi", ("education", "services")),
    ("logistics startup", "Navi Mumbai", ("logistics",)),
    ("yoga studio", "Borivali", ("fitness", "health")),
    ("catering service", "Dombivli", ("food", "services")),
    ("pet clinic", "Powai", ("health",)),
    ("tailoring shop", "Ghatkopar", ("retail",)),
    ("event decorator", "Chembur", ("services",)),
    ("handloom label", "Colaba", ("retail",)),
    ("electronics repair shop", "Lamington Road", ("retail", "services")),
    ("travel agency", "Vashi", ("services", "logistics")),
    ("dance academy", "Malad", ("fitness", "education")),
]


def with_article(name: str) -> str:
    return ("an " if name[0].lower() in "aeiou" else "a ") + name


def _a(key, track, title, problem, ask, days, cats, skills, deliverables):
    return {"key": key, "track": track, "title": title, "problem": problem, "ask": ask, "days": days,
            "cats": cats, "skills": skills, "deliverables": deliverables}


ARCHETYPES: List[Dict[str, Any]] = [
    # ------------------------------ MERN ------------------------------------
    _a("mern_inventory", "MERN", "Inventory dashboard for {biz} in {loc}",
       "Right now stock is tracked in Excel and paper registers and the numbers never match.",
       "Need a web app where staff add stock and I can see what is running low.", 28,
       ("retail", "food", "logistics"), ["React", "Node.js", "Express", "MongoDB", "JWT Auth"],
       [("Role-based login (owner/staff)", "Owner can edit prices; staff can only update quantities"),
        ("Inventory CRUD with SKU search", "Add, edit, delete and search 5,000 items in under 1 second"),
        ("Low-stock alerts", "Dashboard badge and email when quantity falls below the set threshold"),
        ("GST invoice PDF export", "Invoice PDF downloads with GSTIN, HSN and tax split")]),
    _a("mern_booking", "MERN", "Online appointment booking portal for {biz} in {loc}",
       "Bookings come through phone calls and slots get double-booked often.",
       "Want customers to pick a slot online and confirm reservations.", 35,
       ("fitness", "health", "services"), ["React", "Node.js", "MongoDB", "Stripe", "TypeScript"],
       [("Slot calendar with service durations", "No double booking for the same staff member and slot"),
        ("Booking confirmation & reminders", "Booking confirms with calendar invite and confirmation ID"),
        ("Admin schedule view", "Owner sees day/week view and can block slots"),
        ("SMS and email confirmations", "Customer receives confirmation within 1 minute")]),
    _a("mern_tracking", "MERN", "Order tracking web app for {biz} in {loc}",
       "Customers keep calling to ask where their order is.",
       "Need a simple page where customers can see live order status.", 30,
       ("retail", "food", "services"), ["React", "Node.js", "Express", "MongoDB", "Socket.IO"],
       [("Order status pipeline", "Staff move orders through 4 statuses; customer page updates live"),
        ("Customer tracking page via link", "Public link shows only that order, no login needed"),
        ("Staff dashboard", "Filter by status and date, export to CSV"),
        ("WhatsApp-ready share links", "One-tap share of the tracking link")]),
    _a("mern_analytics", "MERN", "Sales analytics dashboard for {biz} in {loc}",
       "Daily sales sit in billing-software exports that nobody reads.",
       "Want a dashboard with daily and monthly numbers and top products.", 21,
       ("retail", "food", "fitness"), ["React", "Node.js", "MongoDB", "Redux", "REST APIs"],
       [("CSV import of billing exports", "Imports 10,000 rows and reports bad rows clearly"),
        ("Revenue and top-product charts", "Daily, weekly, monthly views match the CSV totals"),
        ("Role-based access", "Only the owner sees profit figures"),
        ("Deployed on a cloud host", "Live HTTPS URL with a README")]),
    _a("mern_portal", "MERN", "Student portal and fee tracker for {biz} in {loc}",
       "Fees and attendance are in registers and parents keep asking for updates.",
       "Need a portal where parents can see fees, attendance and notices.", 42,
       ("education", "fitness"), ["React", "Node.js", "Express", "MongoDB", "JWT Auth"],
       [("Parent and admin logins", "Parents see only their own child's data"),
        ("Fee ledger with receipts", "Receipt PDF generated for every payment entry"),
        ("Attendance entry and report", "Teacher marks a batch in under 2 minutes"),
        ("Notice board", "Admin posts a notice and parents see it instantly")]),
    # ------------------------------ Django ----------------------------------
    _a("django_fleet", "Django", "Fleet and delivery management API for {biz} in {loc}",
       "Drivers and parcels are managed over WhatsApp groups and things get lost.",
       "Need a backend and admin panel to assign deliveries and track status.", 45,
       ("logistics",), ["Python", "Django", "Django REST Framework", "PostgreSQL", "Celery"],
       [("Driver, vehicle and parcel models with admin", "Dispatcher creates and assigns a delivery in under 1 minute"),
        ("REST API with token auth", "Documented endpoints for the driver app: list, update status, upload proof"),
        ("Delivery status history", "Every status change stored with timestamp and user"),
        ("Daily summary report", "Scheduled email of deliveries completed and pending")]),
    _a("django_membership", "Django", "Membership and billing system for {biz} in {loc}",
       "Memberships expire without anyone noticing and renewals are chased manually.",
       "Need software to track members, plans and renewals.", 35,
       ("fitness", "education"), ["Python", "Django", "PostgreSQL", "Celery", "Redis"],
       [("Member and plan management", "Create plans, assign to members, see expiry dates"),
        ("Automated renewal reminders", "Reminders sent 7 days and 1 day before expiry"),
        ("Invoice generation", "Sequential GST invoice numbers and PDF download"),
        ("Admin reports", "Monthly revenue and churn export to CSV")]),
    _a("django_records", "Django", "Appointment and patient records portal for {biz} in {loc}",
       "Patient history is in paper files and takes ages to find.",
       "Need a secure portal for appointments and visit notes.", 40,
       ("health",), ["Python", "Django", "PostgreSQL", "Django REST Framework"],
       [("Role-based accounts", "Doctor, receptionist and admin permissions enforced"),
        ("Appointments with reminders", "No overlapping slots; reminder sent the day before"),
        ("Visit notes and file attachments", "Notes searchable by patient name and phone"),
        ("Audit log", "Every record view and edit is logged")]),
    _a("django_reports", "Django", "Excel import and reporting tool for {biz} in {loc}",
       "Monthly reports are made by hand from several Excel sheets.",
       "Want an upload-and-get-report automation.", 21,
       ("retail", "logistics", "services"), ["Python", "Django", "Pandas", "PostgreSQL"],
       [("Excel upload with validation", "Bad rows reported with line numbers; good rows imported"),
        ("Aggregated monthly report", "Totals match the manual calculation on sample data"),
        ("PDF and Excel export", "Report downloads in both formats"),
        ("Basic login", "Only registered staff can upload")]),
    _a("django_marketplace", "Django", "Multi-vendor listings backend for {biz} in {loc}",
       "Vendors send listings on WhatsApp and someone retypes every one of them.",
       "Need a backend where vendors list items and we approve them.", 50,
       ("retail", "services", "food"), ["Python", "Django", "Django REST Framework", "Docker", "AWS"],
       [("Vendor onboarding and approval", "Admin can approve or reject with a reason"),
        ("Listings API with search and filters", "Search by category, price and area in under 500 ms"),
        ("Image upload to S3", "Images resized and served via CDN URL"),
        ("Dockerised deployment", "docker compose up runs the full stack")]),
    # ------------------------------ Flutter ---------------------------------
    _a("flutter_food", "Flutter", "Food ordering app for {biz} in {loc}",
       "Orders come on calls and WhatsApp and get missed during rush hours.",
       "Want our own app for menu, ordering and delivery tracking.", 45,
       ("food",), ["Flutter", "Dart", "Firebase", "UPI Integration", "Push Notifications"],
       [("Menu browsing and cart", "Menu loads from Firestore with images; cart survives app restart"),
        ("Checkout & order confirmation", "Order is confirmed with live receipt status"),
        ("Order status and push notifications", "Customer gets a push on every status change"),
        ("Owner order screen", "New orders appear within 3 seconds with a sound alert")]),
    _a("flutter_classes", "Flutter", "Class booking and membership app for {biz} in {loc}",
       "Members book classes by calling and trainers never know the headcount.",
       "Need a mobile app to book classes and show our location.", 40,
       ("fitness",), ["Flutter", "Dart", "Firebase", "Google Maps API"],
       [("Class schedule and booking", "Members book and cancel; capacity limit enforced"),
        ("Membership plan status", "Shows days left and blocks booking after expiry"),
        ("Google Maps location and directions", "Opens directions to the branch from the app"),
        ("Trainer attendance view", "Trainer sees booked members for each class")]),
    _a("flutter_delivery", "Flutter", "Delivery partner tracking app for {biz} in {loc}",
       "We cannot see where our delivery riders are at any moment.",
       "Need an app with live location for riders and a view for the owner.", 50,
       ("food", "logistics", "retail"),
       ["Flutter", "Dart", "Google Maps API", "Firebase", "Push Notifications"],
       [("Rider login and task list", "Rider sees assigned deliveries and can update status"),
        ("Live location tracking", "Location updates every 10 seconds while on duty"),
        ("Owner map view", "All active riders visible on one map"),
        ("Proof of delivery photo", "Photo uploaded and linked to the order")]),
    _a("flutter_attendance", "Flutter", "Attendance and fee reminder app for {biz} in {loc}",
       "Parents hear about absences and fees only through phone calls.",
       "Want an app that sends reminders automatically.", 35,
       ("education",), ["Flutter", "Dart", "Firebase", "Push Notifications"],
       [("Teacher attendance marking", "Mark a batch in under 2 minutes, works on weak network"),
        ("Parent app with child view", "Parent sees attendance and fee status"),
        ("Automated push reminders", "Fee reminder sent 3 days before the due date"),
        ("Admin screens in app", "Admin edits batches and fee amounts")]),
    _a("flutter_fieldsales", "Flutter", "Offline-first field sales app for {biz} in {loc}",
       "Our salesmen visit shops in areas with poor network and lose orders.",
       "Need an app that works offline and syncs later.", 42,
       ("retail", "logistics"), ["Flutter", "Dart", "SQLite", "REST APIs"],
       [("Offline order capture", "Orders saved locally and synced when online"),
        ("Product and price sync", "Latest price list syncs on app start"),
        ("Sync conflict handling", "No duplicate orders after reconnect"),
        ("Daily visit report", "Report of visits and orders per salesman")]),
    # ------------------------------ Figma -----------------------------------
    _a("figma_app", "Figma", "Mobile app UI/UX design for {biz} in {loc}",
       "We have an app idea but nothing visual to show developers.",
       "Need complete screens and a clickable prototype.", 21,
       ALL_CATS, ["Figma", "UI Design", "Prototyping", "Mobile App Design"],
       [("User flows and wireframes", "Flows for the 3 core journeys approved before visual design"),
        ("High-fidelity screens", "All screens for iOS and Android sizes in Figma"),
        ("Clickable prototype", "Prototype covers every core journey"),
        ("Developer handoff file", "Spacing, colours and assets labelled for handoff")]),
    _a("figma_system", "Figma", "Website redesign and design system for {biz} in {loc}",
       "Our website looks outdated and every page looks different.",
       "Want a fresh look with reusable components.", 28,
       ALL_CATS, ["Figma", "Design Systems", "UI Design", "Wireframing"],
       [("Audit of current site", "List of 10+ issues with screenshots"),
        ("Design system", "Colours, type scale, buttons, forms and cards as components"),
        ("Desktop and mobile page designs", "Home, services, about and contact in both sizes"),
        ("Handoff file", "Styles and components named for developers")]),
    _a("figma_brand", "Figma", "Brand identity and social media kit for {biz} in {loc}",
       "Our logo was made on a phone app and looks unprofessional.",
       "Need a logo, colours and Instagram templates.", 14,
       ("retail", "food", "services"), ["Figma", "Branding", "Illustration", "Adobe Illustrator"],
       [("Logo with 2 revisions", "Final logo in SVG and PNG with light and dark versions"),
        ("Colour and typography guide", "One-page guide with hex codes and fonts"),
        ("Instagram post and story templates", "6 editable templates"),
        ("Visiting card and WhatsApp banner", "Print-ready PDF and web banner")]),
    _a("figma_landing", "Figma", "Landing page design for {biz} in {loc}",
       "We run ads but the landing page converts badly.",
       "Need a clean single-page design that pushes enquiries.", 10,
       ALL_CATS, ["Figma", "Landing Page Design", "UI Design"],
       [("Content outline and wireframe", "Section order agreed before visual design"),
        ("Desktop and mobile design", "Both sizes with real copy, no lorem ipsum"),
        ("Enquiry form and CTA states", "Default, error and success states designed"),
        ("Export for developer", "Assets exported and spacing annotated")]),
    _a("figma_ux", "Figma", "UX audit and booking flow redesign for {biz} in {loc}",
       "Customers drop off midway while booking.",
       "Want someone to find the problems and redesign the flow.", 18,
       ("fitness", "health", "services"), ["Figma", "UX Research", "User Testing", "Prototyping"],
       [("Heuristic review and usability test", "5 user tests recorded; findings ranked by severity"),
        ("Redesigned booking flow", "Fewer steps with a clear before/after comparison"),
        ("Interactive prototype", "Covers the happy path and errors"),
        ("Recommendations document", "Prioritised list with expected impact")]),
    # ------------------------------ Shopify ---------------------------------
    _a("shopify_setup", "Shopify", "Shopify store setup for {biz} in {loc}",
       "We sell only through Instagram DMs and lose track of orders.",
       "Need a proper online store with payments and shipping.", 21,
       ("retail", "food"), ["Shopify", "Liquid", "Theme Customization", "Payment Gateways"],
       [("Theme setup and branding", "Store matches brand colours and logo on mobile and desktop"),
        ("Product catalogue import", "50+ products with variants and images added"),
        ("Checkout and COD configuration", "Test orders succeed for both methods"),
        ("Shipping and GST settings", "Rates by pincode zone and tax shown at checkout")]),
    _a("shopify_theme", "Shopify", "Custom Shopify theme sections for {biz} in {loc}",
       "The free theme cannot do the layouts we want.",
       "Need custom sections for the home page and product page.", 18,
       ("retail", "food"), ["Shopify", "Liquid", "Theme Customization", "JavaScript"],
       [("Custom home page sections", "3 new sections editable from the theme editor"),
        ("Product page enhancements", "Size guide popup and sticky add-to-cart on mobile"),
        ("Performance check", "Mobile Lighthouse performance above 70"),
        ("Documentation", "Short guide on editing the sections")]),
    _a("shopify_migration", "Shopify", "Marketplace to Shopify migration for {biz} in {loc}",
       "We sell on marketplaces and want our own store without losing listings.",
       "Need products and customers moved and the store launched.", 14,
       ("retail", "food"), ["Shopify", "Product Catalog Setup", "Payment Gateways", "SEO"],
       [("Catalogue migration", "All SKUs with prices and images imported correctly"),
        ("SEO-safe URLs and redirects", "Old URLs redirect where applicable"),
        ("Payment and shipping setup", "A test order completes end to end"),
        ("Launch checklist", "Checklist signed off before go-live")]),
    _a("shopify_cro", "Shopify", "Conversion optimisation for the Shopify store of {biz} in {loc}",
       "We get traffic but very few orders.",
       "Want someone to improve checkout, emails and product pages.", 21,
       ("retail", "food"), ["Shopify", "Conversion Optimization", "Klaviyo", "SEO"],
       [("Store audit", "Top 10 conversion blockers with screenshots"),
        ("Product page and checkout fixes", "Fixes implemented and tested on mobile"),
        ("Abandoned cart email flow", "3-email flow live in Klaviyo"),
        ("Before/after report", "Baseline and 2-week metrics compared")]),
    _a("shopify_cod", "Shopify", "Shipping and COD integration for the Shopify store of {biz} in {loc}",
       "COD orders are confirmed by phone, one by one.",
       "Need COD verification and courier integration.", 28,
       ("retail", "food"), ["Shopify", "Shopify Apps", "Liquid", "Payment Gateways"],
       [("Courier aggregator integration", "Labels generated from the Shopify admin"),
        ("COD confirmation flow", "Customer confirms COD via an SMS/WhatsApp link"),
        ("Pincode serviceability check", "Product page shows delivery availability"),
        ("Testing and handover", "10 test orders across zones")]),
    # ------------------------------ WordPress -------------------------------
    _a("wp_site", "WordPress", "WordPress website with booking form for {biz} in {loc}",
       "We have no website and customers cannot find our timings or services.",
       "Need a good-looking site with enquiry and booking forms.", 18,
       ("services", "health", "fitness", "education"), ["WordPress", "Elementor", "PHP", "SEO"],
       [("Design and 5 core pages", "Home, services, gallery, about and contact approved on mobile"),
        ("Booking and enquiry form with email alerts", "Submission reaches owner email and a WhatsApp link"),
        ("Basic on-page SEO", "Titles, meta, sitemap and Google Business link"),
        ("Admin training", "30-minute video on editing content")]),
    _a("wp_woo", "WordPress", "WooCommerce store for {biz} in {loc}",
       "We sell using catalogue PDFs and WhatsApp.",
       "Want an online store with online checkout and delivery by pincode.", 25,
       ("retail", "food"), ["WordPress", "WooCommerce", "PHP", "Payment Gateways"],
       [("Store setup with 40+ products", "Variants, images and categories complete"),
        ("Online checkout and COD", "Test orders succeed for both"),
        ("GST invoices", "Invoice emailed after each order"),
        ("Order emails and admin training", "Branded emails plus a video walkthrough")]),
    _a("wp_plugin", "WordPress", "Enquiry management plugin for {biz} in {loc}",
       "Enquiries land in 3 inboxes and some are never answered.",
       "Need a plugin that collects enquiries and tracks follow-ups in the dashboard.", 21,
       ("services", "health", "education"), ["WordPress", "Custom Plugins", "PHP", "MySQL"],
       [("Custom post type for enquiries", "Every form submission becomes a record"),
        ("Status and notes in admin", "Statuses: new, contacted, won, lost"),
        ("Email notifications", "Owner and assigned staff notified instantly"),
        ("CSV export", "Export filtered enquiries")]),
    _a("wp_speed", "WordPress", "Speed and SEO overhaul for the website of {biz} in {loc}",
       "Our website takes forever to load on mobile and we do not show up on Google.",
       "Want it fast and findable.", 12,
       ALL_CATS, ["WordPress", "Page Speed Optimization", "SEO"],
       [("Speed audit and fixes", "Mobile PageSpeed score improved by 25+ points"),
        ("Image and cache optimisation", "Images compressed; caching configured"),
        ("On-page SEO fixes", "Titles, headings and local-business schema"),
        ("Report", "Before/after metrics with screenshots")]),
    _a("wp_members", "WordPress", "Members-only content site for {biz} in {loc}",
       "We share lessons by WhatsApp and PDFs and cannot control who has access.",
       "Need a site where paid members get content.", 28,
       ("education", "fitness"), ["WordPress", "ACF", "PHP", "Custom Plugins"],
       [("Membership levels and gated content", "Content visible only to the right level"),
        ("Payment integration", "Membership activates after successful payment"),
        ("Custom fields for lesson pages", "Lesson pages built with ACF templates"),
        ("Member dashboard", "Members see purchased content and expiry")]),
]
ARCH_BY_KEY = {a["key"]: a for a in ARCHETYPES}

OUT_OF_SCOPE = ["Native iOS build", "Content writing and photography", "Hosting and domain costs",
                "Third-party licence fees", "Data entry of existing records", "Maintenance after 30 days"]
ASSUMPTIONS = ["Client provides logo, brand colours and sample data", "Client owns all third-party accounts",
               "One round of revisions per milestone", "Feedback within 48 hours of each milestone"]

OPENERS = ["Hi, I have {biz} in {loc}.", "Hello, we run {biz} at {loc}.", "hey, need urgent help. i own {biz} in {loc}.",
           "Namaste, I own {biz} in {loc}.", "Hi team, small business here ({loc}) - {biz}."]
BUDGET_LINES = ["Budget around {k}k, little flexible.", "Max {k}k please, student rates are fine.",
                "Not sure about budget, maybe {k}k?", "Can pay {k}k, 50% advance."]
DEADLINE_LINES = ["Need it in about {w} weeks.", "Want it live before {fest} if possible.",
                  "No fixed deadline but sooner is better.", "Timeline: {w} weeks, a bit urgent."]
FESTIVALS = ["Diwali", "Ganeshotsav", "Navratri", "Eid", "Christmas", "the new financial year"]

REVIEW_POOL = {
    5: ["Delivered ahead of schedule and kept me updated on WhatsApp throughout. Would hire again.",
        "Understood the brief on the first call itself. Clean work, zero rework.",
        "Very professional for a student. The handover document was a big help.",
        "Great communication and handled two late change requests without fuss.",
        "Exactly what we asked for in the brief. Our staff started using it from day one.",
        "Super responsive and honest about timelines. Highly recommended.",
        "Went beyond the brief with small touches we had not thought of.",
        "Quality matches agencies charging three times more."],
    4: ["Good work overall. Took a couple of extra days but the result is solid.",
        "Met the requirements. Communication could be a little more proactive.",
        "Happy with the delivery; a few minor bugs were fixed quickly after handover.",
        "Solid delivery and fair pricing. Would work together again.",
        "Clean output. Needed one round of revisions on the UI."],
    3: ["Work was acceptable but one deliverable was missing on the first submission.",
        "Okay result. Some delays and I had to follow up often.",
        "Core features work; polish and testing were lacking."],
    2: ["Deadline slipped by over a week and two acceptance criteria were missed.",
        "Output needed significant rework; communication was patchy."],
    1: ["Did not deliver what was agreed in the brief."],
}
CLIENT_REVIEW_POOL = ["Clear requirements and prompt deliverable sign-offs.",
                      "Responsive client; feedback was specific and timely.",
                      "Scope changed midway but the client was fair about adjusting the timeline.",
                      "Pleasant to work with.", "Brief was well prepared, which made delivery smooth."]

# --------------------------------------------------------------------------- #
# Personas that encode the five ranking edge cases
# --------------------------------------------------------------------------- #
T1_SKILLS = ["React", "Node.js", "Express", "MongoDB", "JWT Auth"]
T2_SKILLS = ["Flutter", "Dart", "Firebase", "UPI Integration"]
T3_SKILLS = ["Shopify", "Liquid", "Theme Customization", "Payment Gateways"]
T4_SKILLS = ["Flutter", "Dart", "Firebase", "Google Maps API"]
T5_SKILLS = ["Python", "Django", "Django REST Framework", "PostgreSQL"]

SCENARIO_TICKETS = [
    # key, archetype, business name, budget_min, budget_max, skills_required, deadline_days
    ("bayesian_trap", "mern_inventory", "stationery wholesaler", 25000, 40000, T1_SKILLS, 30),
    ("new_freelancer", "flutter_food", "cloud kitchen", 35000, 60000, T2_SKILLS, 45),
    ("filtered_out", "shopify_setup", "boutique", 15000, 30000, T3_SKILLS, 24),
    ("relevance_beats_rating", "flutter_classes", "gym", 30000, 55000, T4_SKILLS, 42),
    ("inactive_penalty", "django_fleet", "logistics startup", 40000, 70000, T5_SKILLS, 50),
]

# n = number of reviews received, mean = exact mean rating, spread = rating shuffling
PERSONAS: List[Dict[str, Any]] = [
    dict(key="bayes_single_perfect", name="Kunal Mhatre", track="MERN", tier="fresher", n=1, mean=5.0,
         skills=T1_SKILLS + ["TypeScript"], rate=(15000, 32000), active=2, window=(40, 120), spread=0),
    dict(key="bayes_forty_solid", name="Siddhesh Parab", track="MERN", tier="early", n=40, mean=4.8,
         skills=T1_SKILLS + ["TypeScript"], rate=(15000, 32000), active=3, window=(12, 700), spread=0),
    dict(key="new_1", name="Mrunal Dalvi", track="Flutter", tier="student", n=0, mean=0,
         skills=T2_SKILLS + ["Riverpod"], rate=(12000, 30000), active=1),
    dict(key="new_2", name="Aryan Sutar", track="Flutter", tier="student", n=0, mean=0,
         skills=T2_SKILLS + ["Push Notifications"], rate=(10000, 28000), active=0),
    dict(key="new_3", name="Pooja Wagh", track="Flutter", tier="fresher", n=0, mean=0,
         skills=T2_SKILLS + ["REST APIs"], rate=(14000, 34000), active=4),
    dict(key="new_4", name="Faizan Shaikh", track="Flutter", tier="student", n=0, mean=0,
         skills=T2_SKILLS + ["Google Maps API"], rate=(9000, 26000), active=2),
    dict(key="new_5", name="Trupti Salvi", track="Flutter", tier="fresher", n=0, mean=0,
         skills=T2_SKILLS + ["Bloc"], rate=(15000, 36000), active=6),
    dict(key="new_6", name="Harshal Lad", track="Flutter", tier="student", n=0, mean=0,
         skills=T2_SKILLS + ["SQLite"], rate=(11000, 29000), active=3),
    dict(key="unavailable_1", name="Neelam Bhosale", track="Shopify", tier="early", n=18, mean=4.9,
         skills=T3_SKILLS + ["Conversion Optimization"], rate=(14000, 26000), active=5, available=False,
         window=(10, 650)),
    dict(key="unavailable_2", name="Rajesh Iyer", track="Shopify", tier="early", n=18, mean=4.9,
         skills=T3_SKILLS + ["Klaviyo"], rate=(13000, 25000), active=9, available=False, window=(10, 650)),
    dict(key="overpriced_1", name="Karishma Mehta", track="Shopify", tier="early", n=15, mean=4.8,
         skills=T3_SKILLS + ["Shopify Apps"], rate=(80000, 140000), active=4, window=(10, 600)),
    dict(key="overpriced_2", name="Vivek Agarwal", track="Shopify", tier="early", n=15, mean=4.8,
         skills=T3_SKILLS + ["SEO"], rate=(95000, 160000), active=7, window=(10, 600)),
    dict(key="filter_control", name="Sanjana Naik", track="Shopify", tier="fresher", n=14, mean=4.6,
         skills=T3_SKILLS + ["Klaviyo"], rate=(12000, 24000), active=3, window=(10, 600)),
    dict(key="flutter_43", name="Amol Chavan", track="Flutter", tier="early", n=20, mean=4.3,
         skills=T4_SKILLS + ["Riverpod"], rate=(18000, 42000), active=5, window=(10, 650)),
    dict(key="wordpress_49", name="Rhea Fernandes", track="WordPress", tier="early", n=20, mean=4.9,
         skills=["WordPress", "WooCommerce", "PHP", "Elementor", "ACF", "SEO"], rate=(9000, 22000), active=4,
         window=(10, 650)),
    dict(key="inactive_strong", name="Devika Joshi", track="Django", tier="early", n=30, mean=4.8,
         skills=T5_SKILLS + ["Celery", "Redis"], rate=(28000, 60000), active=180, window=(190, 700)),
    dict(key="active_peer", name="Yusuf Ansari", track="Django", tier="early", n=28, mean=4.7,
         skills=T5_SKILLS + ["Celery", "Redis"], rate=(28000, 60000), active=2, window=(8, 650)),
]


# =========================================================================== #
# SQL value wrappers
# =========================================================================== #
class Ts(int):
    """timestamptz: this many HOURS before now()."""


class DateOff(int):
    """date: current_date + this many DAYS (negative = past)."""


class Json:
    def __init__(self, obj: Any) -> None:
        self.obj = obj


class Arr:
    def __init__(self, items: Sequence[str]) -> None:
        self.items = list(items)


class Vec:
    def __init__(self, values: Sequence[float]) -> None:
        self.values = list(values)


def q(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def sql_value(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, Ts):
        return f"now() - interval '{int(v)} hours'"
    if isinstance(v, DateOff):
        d = int(v)
        return "current_date" if d == 0 else (f"current_date - {-d}" if d < 0 else f"current_date + {d}")
    if isinstance(v, Json):
        return q(json.dumps(v.obj, separators=(",", ":"), ensure_ascii=False, sort_keys=True)) + "::jsonb"
    if isinstance(v, Arr):
        if not v.items:
            return "'{}'::text[]"
        return "array[" + ", ".join(q(x) for x in v.items) + "]::text[]"
    if isinstance(v, Vec):
        return q("[" + ",".join(f"{x:.4f}" for x in v.values) + "]")
    if isinstance(v, (int, float)):
        return str(v)
    return q(str(v))


def insert_stmt(table: str, cols: Sequence[str], rows: Sequence[Dict[str, Any]], *,
                chunk: int = 100, conflict: str = "on conflict do nothing") -> str:
    if not rows:
        return ""
    out: List[str] = []
    for i in range(0, len(rows), chunk):
        part = rows[i:i + chunk]
        values = ",\n".join("  (" + ", ".join(sql_value(r[c]) for c in cols) + ")" for r in part)
        out.append(f"insert into {table} ({', '.join(cols)}) values\n{values}\n{conflict};\n")
    return "\n".join(out)


# =========================================================================== #
# Helpers
# =========================================================================== #
def round_to(x: float, step: int) -> int:
    return int(round(x / step) * step)


def inr(n: int) -> str:
    s = str(int(n))
    if len(s) <= 3:
        return s
    head, tail = s[:-3], s[-3:]
    parts: List[str] = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return ",".join(parts + [tail])


def slugify(name: str) -> str:
    return "".join(c.lower() if c.isalnum() else "-" for c in name).strip("-")


def ratings_with_mean(n: int, mean: float, spread: int = 2, floor: Optional[int] = None) -> List[int]:
    """n integer ratings in [1,5] whose sum is exactly round(n * mean)."""
    if n <= 0:
        return []
    total = int(n * mean + 0.5)
    total = max(n, min(5 * n, total))
    base = total // n
    arr = [base] * n
    for i in random.sample(range(n), total - base * n):
        arr[i] += 1
    lo = floor if floor is not None else max(1, int(mean) - 1)
    for _ in range(spread * n):
        i, j = random.randrange(n), random.randrange(n)
        if i != j and arr[i] < 5 and arr[j] > lo and random.random() < 0.5:
            arr[i] += 1
            arr[j] -= 1
    random.shuffle(arr)
    assert sum(arr) == total and all(1 <= x <= 5 for x in arr)
    return arr


_TOKEN_CACHE: Dict[str, List[float]] = {}


def _token_vec(token: str) -> List[float]:
    v = _TOKEN_CACHE.get(token)
    if v is None:
        r = random.Random("briefready-token:" + token)
        v = [r.gauss(0.0, 1.0) for _ in range(EMBED_DIM)]
        _TOKEN_CACHE[token] = v
    return v


def synthetic_embedding(tokens: Sequence[Tuple[str, float]], noise_key: str, noise: float = 0.25) -> List[float]:
    """Deterministic pseudo-embedding: weighted sum of per-token random vectors + small noise, L2-normalised.
    Cosine similarity therefore tracks token (skill) overlap."""
    acc = [0.0] * EMBED_DIM
    for tok, w in tokens:
        tv = _token_vec(tok.lower())
        for i in range(EMBED_DIM):
            acc[i] += w * tv[i]
    r = random.Random("briefready-noise:" + noise_key)
    for i in range(EMBED_DIM):
        acc[i] += noise * r.gauss(0.0, 1.0)
    norm = math.sqrt(sum(x * x for x in acc))
    return [round(x / norm, 4) + 0.0 for x in acc]


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    num = sum(x * y for x, y in zip(a, b))
    den = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    return num / den if den else 0.0


class NamePool:
    def __init__(self, reserved: Sequence[str]) -> None:
        self.used = set(reserved)

    def make(self) -> str:
        for _ in range(10_000):
            first = random.choice(FIRST_M if random.random() < 0.5 else FIRST_F)
            name = f"{first} {random.choice(SURNAMES)}"
            if name not in self.used:
                self.used.add(name)
                return name
        raise RuntimeError("name pool exhausted")


# =========================================================================== #
# Dataset container
# =========================================================================== #
TABLE_COLUMNS: Dict[str, List[str]] = {
    "auth_users": ["instance_id", "id", "aud", "role", "email", "encrypted_password", "email_confirmed_at",
                   "raw_app_meta_data", "raw_user_meta_data", "created_at", "updated_at", "confirmation_token",
                   "recovery_token", "email_change_token_new", "email_change"],
    "profiles": ["id", "role", "full_name", "avatar_url", "is_guest", "created_at"],
    "freelancer_profiles": ["user_id", "display_name", "headline", "bio", "skills", "min_project_budget", "max_project_budget",
                            "available", "portfolio_url", "github_url", "embedding", "last_active_at"],
    "past_projects": ["id", "freelancer_id", "title", "brief_summary", "completed_at"],
    "tickets": ["id", "owner_id", "title", "raw_request", "brief", "readiness_score", "skills",
                "budget_min", "budget_max", "deadline", "status", "assigned_freelancer_id", "agreed_price",
                "embedding", "published_at", "assigned_at", "completed_at", "created_at"],
    "proposals": ["id", "ticket_id", "freelancer_id", "price", "timeline_days", "note", "status", "created_at"],
    "servers": ["id", "ticket_id", "name", "owner_id", "freelancer_id", "brief", "brief_version", "agreed_price", "status", "created_at"],
    "brief_versions": ["id", "server_id", "version", "brief", "created_by", "created_at"],
    "milestones": ["id", "server_id", "title", "brief_item_id", "position", "status", "due_date", "created_at"],
    "reviews": ["id", "server_id", "reviewer_id", "reviewee_id", "reviewee_role", "rating", "comment", "counts_for_ranking", "created_at"],
}


@dataclass
class Dataset:
    rows: Dict[str, List[Dict[str, Any]]] = field(default_factory=lambda: {k: [] for k in TABLE_COLUMNS})
    # id -> metadata (track, tier, persona key, ...) for freelancers; used by tests/validation
    fl_meta: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    client_ids: List[str] = field(default_factory=list)
    edge_cases: Dict[str, Any] = field(default_factory=dict)
    with_embeddings: bool = True


# =========================================================================== #
# Builders
# =========================================================================== #
def _pick_track() -> str:
    names = list(TRACKS)
    return random.choices(names, weights=[TRACKS[t]["weight"] for t in names], k=1)[0]


def _pick_skills(track: str) -> List[str]:
    t = TRACKS[track]
    core = list(t["core"])
    if random.random() < 0.12 and len(core) > 2:
        core.pop(random.randrange(1, len(core)))
    skills = core + random.sample(t["extra"], k=random.randint(2, 5))
    if random.random() < 0.20:
        other = random.choice([k for k in TRACKS if k != track])
        for s in random.sample(TRACKS[other]["core"], k=random.randint(1, 2)):
            if s not in skills:
                skills.append(s)
    return skills


def _headline_and_bio(name: str, track: str, tier: str, skills: Sequence[str], loc: str) -> Tuple[str, str]:
    label = TRACKS[track]["label"]
    degree = random.choice(DEGREES)
    top = ", ".join(skills[:3])
    langs = random.choice(LANGS)
    if tier == "student":
        yr = random.choice(["Second-year", "Third-year", "Final-year"])
        headline = f"{yr} {degree} student | {label} | {loc}"
        bio = (f"{yr} {degree} student from {loc} building real client projects alongside college. "
               f"Comfortable with {top}. Prefers small, well-scoped briefs with clear milestones. "
               f"Works in {langs}.")
    elif tier == "fresher":
        headline = f"Fresher {label} | {loc} | open to freelance"
        bio = (f"Recent {degree} graduate from {loc} freelancing since college. Hands-on with {top}. "
               f"Documents handovers properly and replies within a few hours. Works in {langs}.")
    else:
        yrs = random.randint(1, 3)
        headline = f"{label} | {yrs}+ yrs | {loc}"
        bio = (f"{label.capitalize()} with {yrs}+ years of client work for small businesses across Mumbai. "
               f"Strong in {top}. Comfortable turning messy requests into scoped milestones. Works in {langs}.")
    return headline, bio


def _rate_band(track: str, tier: str) -> Tuple[int, int]:
    base = {"student": (3000, 9000), "fresher": (6000, 15000), "early": (12000, 30000)}[tier]
    f = TRACK_PRICE_FACTOR[track]
    lo = round_to(random.uniform(*base) * f, 500)
    hi = round_to(lo * random.uniform(1.7, 3.0), 500)
    return max(lo, 1500), max(hi, lo + 1000)


def _fake_id(prefix: str, used: set) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"
    while True:
        v = prefix + "".join(random.choices(alphabet, k=10))
        if v not in used:
            used.add(v)
            return v


def build_dataset(with_embeddings: bool = True) -> Dataset:
    random.seed(SEED)
    ds = Dataset(with_embeddings=with_embeddings)
    R = ds.rows
    pool = NamePool([p["name"] for p in PERSONAS])
    used_ext_ids: set = set()
    ticket_counter = [0]

    # ---------------------------------------------------------------- clients
    clients: List[Dict[str, Any]] = []
    for i in range(N_CLIENTS):
        name = pool.make()
        cid = uid(f"client:{i + 1:03d}")
        clients.append({"id": cid, "name": name, "created_h": random.randint(2000, 17000)})
        ds.client_ids.append(cid)

    # ---------------------------------------------------------- freelancers
    fls: List[Dict[str, Any]] = []

    def new_freelancer(idx: int, name: str, track: str, tier: str, skills: List[str],
                       rate: Tuple[int, int], available: bool, active_days: int,
                       persona: Optional[str], n_reviews: int, mean: float, window: Tuple[int, int],
                       spread: int) -> Dict[str, Any]:
        loc = random.choice(LOCALITIES)
        headline, bio = _headline_and_bio(name, track, tier, skills, loc)
        slug = slugify(name)
        fl = {
            "id": uid(f"freelancer:{idx:03d}"), "idx": idx, "name": name, "slug": slug, "track": track,
            "tier": tier, "skills": skills, "rate": rate, "available": available, "loc": loc,
            "headline": headline, "bio": bio, "active_days": active_days, "active_h": active_days * 24 + random.randint(0, 23),
            "persona": persona, "n": n_reviews, "mean": mean, "window": window, "spread": spread,
            "projects": [],
        }
        fls.append(fl)
        return fl

    idx = 0
    for p in PERSONAS:
        idx += 1
        new_freelancer(idx, p["name"], p["track"], p["tier"], list(p["skills"]), p["rate"],
                       p.get("available", True), p["active"], p["key"], p["n"], p["mean"],
                       p.get("window", (10, 400)), p.get("spread", 2))

    for _ in range(N_FREELANCERS - len(PERSONAS)):
        idx += 1
        track = _pick_track()
        tier = random.choices(["student", "fresher", "early"], weights=[40, 35, 25], k=1)[0]
        skills = _pick_skills(track)
        rate = _rate_band(track, tier)
        available = random.random() > 0.12
        if random.random() < 0.05:  # a few genuinely expensive profiles in the general pool
            rate = (rate[0] * 4, rate[1] * 4)
        r = random.random()
        active_days = (random.randint(0, 25) if r < 0.70 else random.randint(26, 120) if r < 0.90
                       else random.randint(121, 400))
        r = random.random()
        n = 0 if r < 0.28 else random.randint(1, 2) if r < 0.62 else random.randint(3, 6) if r < 0.88 else random.randint(7, 12)
        mean = min(4.95, max(3.3, random.gauss(4.4, 0.35)))
        hi_days = {"student": 330, "fresher": 520, "early": 720}[tier]
        new_freelancer(idx, pool.make(), track, tier, skills, rate, available, active_days, None, n, mean,
                       (max(6, active_days), max(hi_days, active_days + 30)), 2)

    # Make sure there is a deep bench of established, available, normally-priced Flutter devs so that
    # the "reserved slots for new freelancers" scenario has real competition for the top 10.
    flutter_general = [f for f in fls if f["persona"] is None and f["track"] == "Flutter"
                       and f["available"] and f["rate"][1] < 60000]
    boosted = sum(1 for f in flutter_general if f["n"] >= 6)
    for f in flutter_general:
        if boosted >= 12:
            break
        if f["n"] < 6:
            f["n"] = random.randint(6, 10)
            f["mean"] = max(f["mean"], 4.2)
            boosted += 1

    general = [f for f in fls if f["persona"] is None]
    persona_by_key = {f["persona"]: f for f in fls if f["persona"]}

    # --------------------------------------------------------------- projects
    def make_brief(arch: Dict[str, Any], title: str, bmin: int, bmax: int, days: int, skills: List[str]) -> Dict[str, Any]:
        deliverables = [{"id": f"d{i + 1}", "title": t, "acceptance": a} for i, (t, a) in enumerate(arch["deliverables"])]
        return {
            "version": 1, "verified": True, "title": title,
            "summary": f"{title}. {arch['problem']} Scope: {len(deliverables)} deliverables in about {days} days.",
            "problem": arch["problem"], "deliverables": deliverables, "skills_required": list(skills),
            "timeline_days": days, "budget_inr": {"min": bmin, "max": bmax},
            "out_of_scope": random.sample(OUT_OF_SCOPE, 2), "assumptions": random.sample(ASSUMPTIONS, 2),
        }

    def raw_request(arch: Dict[str, Any], biz: str, loc: str, bmax: int, days: int) -> str:
        k = max(1, round(bmax * random.uniform(0.7, 0.95) / 1000))
        parts = [random.choice(OPENERS).format(biz=with_article(biz), loc=loc), arch["problem"], arch["ask"],
                 random.choice(BUDGET_LINES).format(k=k),
                 random.choice(DEADLINE_LINES).format(w=max(1, round(days / 7)), fest=random.choice(FESTIVALS))]
        return " ".join(parts)

    def pick_biz(arch: Dict[str, Any], forced: Optional[str] = None) -> Tuple[str, str]:
        if forced:
            for name, loc, _ in BUSINESSES:
                if name == forced:
                    return name, loc
            raise KeyError(forced)
        ok = [b for b in BUSINESSES if set(b[2]) & set(arch["cats"])]
        b = random.choice(ok)
        return b[0], b[1]

    def next_ticket_id() -> Tuple[str, int]:
        ticket_counter[0] += 1
        n = ticket_counter[0]
        return uid(f"ticket:{n:04d}"), n

    def add_ticket(*, client_id: str, arch: Dict[str, Any], biz: str, loc: str, status: str, created_h: int,
                   bmin: int, bmax: int, days: int, skills: List[str], readiness: int,
                   deadline: Optional[DateOff], embed: bool, assigned_fl: Optional[str] = None,
                   agreed_price: Optional[int] = None, assigned_h: Optional[int] = None,
                   completed_h: Optional[int] = None) -> Dict[str, Any]:
        tid, n = next_ticket_id()
        title = arch["title"].format(biz=with_article(biz), loc=loc)
        emb = None
        if embed and ds.with_embeddings:
            emb = Vec(synthetic_embedding([(s, 1.0) for s in skills] + [("track:" + arch["track"], 2.0)], f"ticket:{n}"))
        safe_skills = skills if skills else ["general"]
        row = {
            "id": tid, "owner_id": client_id, "title": title,
            "raw_request": raw_request(arch, biz, loc, bmax, days),
            "brief": Json(make_brief(arch, title, bmin, bmax, days, safe_skills)),
            "readiness_score": readiness, "skills": Arr([s.lower() for s in safe_skills]), "budget_min": bmin, "budget_max": bmax,
            "deadline": deadline, "status": status,
            "assigned_freelancer_id": assigned_fl, "agreed_price": agreed_price,
            "embedding": emb,
            "published_at": Ts(max(0, created_h - 1)) if status != "draft" else None,
            "assigned_at": Ts(assigned_h) if assigned_h is not None else None,
            "completed_at": Ts(completed_h) if completed_h is not None else None,
            "created_at": Ts(created_h),
        }
        R["tickets"].append(row)
        return row

    def add_proposal(ticket_id: str, fl_id: str, price: int, days: int, status: str, created_h: int) -> Dict[str, Any]:
        notes = ["I have built something similar before and can share a demo link.",
                 "Happy to start this week. I will split the work into the listed milestones.",
                 "Can deliver in the timeline mentioned; two revision rounds per milestone included.",
                 "Comfortable with the stack. Will share a Figma/wireframe preview before coding.",
                 ""]
        row = {"id": uid(f"proposal:{ticket_id}:{fl_id}"), "ticket_id": ticket_id, "freelancer_id": fl_id,
               "price": price, "timeline_days": days, "note": random.choice(notes), "status": status,
               "created_at": Ts(max(0, created_h))}
        R["proposals"].append(row)
        return row

    def add_server(ticket: Dict[str, Any], client_id: str, fl_id: str, price: int, status: str, created_h: int) -> Dict[str, Any]:
        sid = uid(f"server:{ticket['id']}")
        row = {"id": sid, "ticket_id": ticket["id"], "name": ticket["title"],
               "owner_id": client_id, "freelancer_id": fl_id, "brief": ticket["brief"],
               "brief_version": 1, "agreed_price": price, "status": status, "created_at": Ts(created_h)}
        R["servers"].append(row)
        R["brief_versions"].append({
            "id": uid(f"briefver:{sid}:1"), "server_id": sid, "version": 1,
            "brief": ticket["brief"], "created_by": client_id, "created_at": Ts(created_h),
        })
        return row

    def add_milestones(server: Dict[str, Any], ticket: Dict[str, Any], price: int, mode: str, server_h: int) -> None:
        deliverables = ticket["brief"].obj["deliverables"]
        for i, d in enumerate(deliverables):
            ms_h = max(1, server_h - random.randint(1, 12) - i)
            if mode == "completed":
                m_status = "accepted"
            elif i == 0:
                m_status = "submitted"
            elif i == 1:
                m_status = "in_progress" if random.random() < 0.5 else "pending"
            else:
                m_status = "pending"
            ms_id = uid(f"milestone:{server['id']}:{i + 1}")
            R["milestones"].append({"id": ms_id, "server_id": server["id"], "title": d["title"],
                                    "brief_item_id": d["id"], "position": i + 1, "status": m_status,
                                    "due_date": DateOff(14 + i * 7), "created_at": Ts(ms_h)})

    def competitor_pool(fl: Dict[str, Any]) -> List[Dict[str, Any]]:
        return [g for g in general if g["track"] == fl["track"] and g["id"] != fl["id"]]

    def make_project(fl: Dict[str, Any], client_id: str, *, mode: str, completed_days: int = 0,
                     rating: Optional[int] = None, with_milestones: bool = False) -> Dict[str, Any]:
        arch = random.choice([a for a in ARCHETYPES if a["track"] == fl["track"]])
        biz, loc = pick_biz(arch)
        days = max(7, int(arch["days"] * random.uniform(0.8, 1.25)))
        price = round_to(random.uniform(*fl["rate"]), 500)
        bmin = max(500, min(round_to(price * random.uniform(0.8, 0.95), 500), price))
        bmax = max(round_to(price * random.uniform(1.05, 1.3), 500), price)
        if mode == "completed":
            completed_h = completed_days * 24 + random.randint(0, 23)
            server_h = completed_h + days * 24
        else:
            server_h = random.randint(4, 35) * 24 + random.randint(0, 23)
        ticket_h = server_h + random.randint(24, 72)
        status = "completed" if mode == "completed" else "assigned"
        ticket = add_ticket(client_id=client_id, arch=arch, biz=biz, loc=loc, status=status, created_h=ticket_h,
                            bmin=bmin, bmax=bmax, days=days, skills=list(arch["skills"]),
                            readiness=random.randint(72, 98),
                            deadline=DateOff(-completed_days) if mode == "completed" else DateOff(random.randint(7, 40)),
                            embed=False, assigned_fl=fl["id"], agreed_price=price,
                            assigned_h=server_h, completed_h=completed_h if mode == "completed" else None)
        prop_h = server_h + random.randint(1, max(1, min(20, ticket_h - server_h - 1)))
        add_proposal(ticket["id"], fl["id"], price, days, "accepted", prop_h)
        rivals = competitor_pool(fl)
        for rv in random.sample(rivals, k=min(len(rivals), random.choice([0, 1, 1, 2]))):
            rp = max(1000, round_to(price * random.uniform(0.8, 1.25), 500))
            add_proposal(ticket["id"], rv["id"], rp, max(7, days + random.randint(-5, 8)), "rejected",
                         server_h + random.randint(1, max(1, min(20, ticket_h - server_h - 1))))
        server = add_server(ticket, client_id, fl["id"], price, "completed" if mode == "completed" else "active", server_h)
        if with_milestones:
            add_milestones(server, ticket, price, mode, server_h)
        if mode == "completed":
            review_h = max(1, completed_h - random.randint(24, 96))
            R["reviews"].append({
                "id": uid(f"review:{server['id']}:client"), "server_id": server["id"], "reviewer_id": client_id,
                "reviewee_id": fl["id"], "reviewee_role": "freelancer", "rating": rating,
                "comment": "" if random.random() < 0.15 else random.choice(REVIEW_POOL[rating]),
                "counts_for_ranking": True, "created_at": Ts(review_h)})
            if random.random() < 0.35:
                R["reviews"].append({
                    "id": uid(f"review:{server['id']}:freelancer"), "server_id": server["id"],
                    "reviewer_id": fl["id"], "reviewee_id": client_id, "reviewee_role": "owner",
                    "rating": random.choices([5, 4, 3, 2], weights=[55, 30, 12, 3], k=1)[0],
                    "comment": random.choice(CLIENT_REVIEW_POOL),
                    "counts_for_ranking": True, "created_at": Ts(max(0, review_h - random.randint(0, 24)))})
        fl["projects"].append({"ticket_id": ticket["id"], "server_id": server["id"], "price": price,
                               "created_h": ticket_h, "completed_days": completed_days})
        return ticket

    completed_index = 0
    for fl in fls:
        if fl["n"] == 0:
            continue
        lo, hi = fl["window"]
        lo = max(lo, fl["active_days"] + 4)  # a freelancer is never "last active" before their newest review
        hi = max(hi, lo)
        days_list = sorted(random.randint(lo, hi) for _ in range(fl["n"]))
        ratings = ratings_with_mean(fl["n"], fl["mean"], spread=fl["spread"],
                                    floor=4 if fl["mean"] >= 4.7 and fl["persona"] else None)
        for d, rt in zip(days_list, ratings):
            completed_index += 1
            make_project(fl, random.choice(clients)["id"], mode="completed", completed_days=d, rating=rt,
                         with_milestones=(completed_index % 22 == 0))

    # Active servers (assigned tickets, deliverable milestones)
    active_pool = [g for g in general if g["available"] and g["rate"][1] < 60000]
    for fl in random.sample(active_pool, k=N_ACTIVE_SERVERS):
        make_project(fl, random.choice(clients)["id"], mode="active", with_milestones=True)

    # ------------------------------------------------------- scenario tickets
    scenario_ids: Dict[str, str] = {}
    for i, (key, akey, biz_name, bmin, bmax, skills, dl) in enumerate(SCENARIO_TICKETS):
        arch = ARCH_BY_KEY[akey]
        biz, loc = pick_biz(arch, forced=biz_name)
        t = add_ticket(client_id=clients[i]["id"], arch=arch, biz=biz, loc=loc, status="open",
                       created_h=random.randint(6, 72), bmin=bmin, bmax=bmax, days=arch["days"],
                       skills=list(skills), readiness=random.randint(90, 97), deadline=DateOff(dl), embed=True)
        scenario_ids[key] = t["id"]

    # General open tickets with pending proposals
    for _ in range(N_GENERAL_OPEN_TICKETS):
        arch = random.choice(ARCHETYPES)
        biz, loc = pick_biz(arch)
        days = arch["days"]
        mid = days * random.uniform(800, 1500) * TRACK_PRICE_FACTOR[arch["track"]]
        bmin, bmax = round_to(mid * 0.85, 500), round_to(mid * 1.2, 500)
        client = random.choice(clients)
        t = add_ticket(client_id=client["id"], arch=arch, biz=biz, loc=loc, status="open",
                       created_h=random.randint(2, 20 * 24), bmin=bmin, bmax=bmax, days=days,
                       skills=list(arch["skills"]), readiness=random.randint(75, 96),
                       deadline=DateOff(random.randint(14, 60)), embed=True)
        cands = [g for g in general if g["track"] == arch["track"] and g["available"] and g["rate"][0] <= bmax * 1.5]
        for fl in random.sample(cands, k=min(len(cands), random.randint(2, 4))):
            price = max(1000, round_to(random.uniform(bmin * 0.9, bmax), 500))
            add_proposal(t["id"], fl["id"], price, max(7, days + random.randint(-5, 10)), "pending",
                         max(0, int(R["tickets"][-1]["created_at"]) - random.randint(1, 24)))

    # Drafts and cancelled tickets
    for i in range(N_DRAFT_TICKETS):
        arch = random.choice(ARCHETYPES)
        biz, loc = pick_biz(arch)
        client = random.choice(clients)
        t = add_ticket(client_id=client["id"], arch=arch, biz=biz, loc=loc, status="draft",
                       created_h=random.randint(1, 10 * 24), bmin=0, bmax=0, days=arch["days"],
                       skills=["general"], readiness=random.randint(10, 55), deadline=None, embed=False)
        t["brief"] = Json({"version": 1, "verified": False})
    for i in range(N_CANCELLED_TICKETS):
        arch = random.choice(ARCHETYPES)
        biz, loc = pick_biz(arch)
        client = random.choice(clients)
        mid = arch["days"] * 1000
        add_ticket(client_id=client["id"], arch=arch, biz=biz, loc=loc, status="cancelled",
                   created_h=random.randint(30 * 24, 200 * 24), bmin=round_to(mid * 0.8, 500),
                   bmax=round_to(mid * 1.2, 500), days=arch["days"], skills=list(arch["skills"]),
                   readiness=random.randint(60, 85), deadline=None, embed=False)

    # ------------------------------------------------------- past projects
    counts = {f["id"]: 1 for f in fls}
    extra = N_PAST_PROJECTS - len(fls)
    while extra > 0:
        f = random.choice(fls)
        if counts[f["id"]] < 6:
            counts[f["id"]] += 1
            extra -= 1
    for fl in fls:
        archs = [a for a in ARCHETYPES if a["track"] == fl["track"]]
        chosen = [random.choice(archs) for _ in range(counts[fl["id"]])]
        for j, arch in enumerate(chosen):
            biz, loc = pick_biz(arch)
            days = max(7, int(arch["days"] * random.uniform(0.8, 1.25)))
            price = round_to(random.uniform(*fl["rate"]), 500)
            delivered = "; ".join(t for t, _ in arch["deliverables"])
            title = arch["title"].format(biz=with_article(biz), loc=loc)
            summary = (f"Client: {biz} in {loc}. Brief: {arch['problem']} {arch['ask']} "
                       f"Delivered: {delivered}. Stack: {', '.join(arch['skills'])}. "
                       f"Timeline: {max(1, round(days / 7))} weeks. Budget: \u20b9{inr(price)}.")
            R["past_projects"].append({
                "id": uid(f"past:{fl['id']}:{j}"), "freelancer_id": fl["id"], "title": title,
                "brief_summary": summary, "completed_at": DateOff(-random.randint(15, 900))})

    # ------------------------------------------------- users / profiles rows
    def user_rows(user_id: str, email: str, name: str, role: str, created_h: int) -> None:
        meta = {"role": role, "full_name": name}
        R["auth_users"].append({
            "instance_id": INSTANCE_ID, "id": user_id, "aud": "authenticated", "role": "authenticated",
            "email": email, "encrypted_password": "", "email_confirmed_at": Ts(created_h),
            "raw_app_meta_data": Json({"provider": "email", "providers": ["email"]}),
            "raw_user_meta_data": Json(meta), "created_at": Ts(created_h), "updated_at": Ts(created_h),
            "confirmation_token": "", "recovery_token": "", "email_change_token_new": "", "email_change": ""})
        avatar = f"https://avatars.example.com/{slugify(name)}.png" if random.random() < 0.7 else None
        R["profiles"].append({"id": user_id, "role": role, "full_name": name, "avatar_url": avatar,
                              "is_guest": False, "created_at": Ts(created_h)})

    for c in clients:
        user_rows(c["id"], f"{slugify(c['name'])}.{c['id'][:4]}@briefready.test", c["name"], "client", c["created_h"])

    for fl in fls:
        first_h = max([p["created_h"] for p in fl["projects"]] + [fl["active_h"]])
        fl["created_h"] = first_h + random.randint(24, 2000)
        user_rows(fl["id"], f"{fl['slug']}.{fl['id'][:4]}@briefready.test", fl["name"], "freelancer", fl["created_h"])
        has_gh = fl["track"] != "Figma" or random.random() < 0.3
        emb = None
        if with_embeddings:
            emb = Vec(synthetic_embedding([(s, 1.0) for s in fl["skills"]] + [("track:" + fl["track"], 2.0)],
                                          f"freelancer:{fl['idx']}"))
        R["freelancer_profiles"].append({
            "user_id": fl["id"], "display_name": fl["name"], "headline": fl["headline"], "bio": fl["bio"],
            "skills": Arr([s.lower() for s in fl["skills"]]),
            "min_project_budget": fl["rate"][0], "max_project_budget": fl["rate"][1], "available": fl["available"],
            "portfolio_url": f"https://portfolio.example.com/{fl['slug']}",
            "github_url": f"https://github.com/briefready-mock-{fl['slug']}" if has_gh else None,
            "embedding": emb, "last_active_at": Ts(fl["active_h"])})
        ds.fl_meta[fl["id"]] = {"track": fl["track"], "tier": fl["tier"], "persona": fl["persona"],
                                "name": fl["name"], "skills": list(fl["skills"]), "available": fl["available"],
                                "rate": fl["rate"], "active_days": fl["active_days"]}

    ds.edge_cases = {
        "tickets": scenario_ids,
        "freelancers": {k: v["id"] for k, v in persona_by_key.items()},
        "queries": {
            "bayesian_trap": {"ticket": scenario_ids["bayesian_trap"], "skills": T1_SKILLS, "budget": (25000, 40000)},
            "new_freelancer": {"ticket": scenario_ids["new_freelancer"], "skills": T2_SKILLS, "budget": (35000, 60000)},
            "filtered_out": {"ticket": scenario_ids["filtered_out"], "skills": T3_SKILLS, "budget": (15000, 30000)},
            "relevance_beats_rating": {"ticket": scenario_ids["relevance_beats_rating"], "skills": T4_SKILLS,
                                       "budget": (30000, 55000)},
            "inactive_penalty": {"ticket": scenario_ids["inactive_penalty"], "skills": T5_SKILLS, "budget": (40000, 70000)},
        },
    }
    return ds


# =========================================================================== #
# Validation (used by the CLI and by tests)
# =========================================================================== #
def review_stats(ds: Dataset) -> Dict[str, Tuple[int, int]]:
    """freelancer id -> (review_count, rating_sum) over reviews whose reviewee is that freelancer."""
    out: Dict[str, List[int]] = {}
    for r in ds.rows["reviews"]:
        if r["reviewee_id"] in ds.fl_meta:
            out.setdefault(r["reviewee_id"], []).append(r["rating"])
    return {k: (len(v), sum(v)) for k, v in out.items()}


def validate_dataset(ds: Dataset) -> None:
    R = ds.rows

    def need(cond: bool, msg: str) -> None:
        if not cond:
            raise AssertionError(msg)

    need(len(ds.fl_meta) == N_FREELANCERS, "freelancer count")
    need(len(ds.client_ids) == N_CLIENTS, "client count")
    need(len(R["past_projects"]) == N_PAST_PROJECTS, "past project count")
    need(len(R["freelancer_profiles"]) == N_FREELANCERS, "freelancer_profiles count")

    ids = [u["id"] for u in R["auth_users"]]
    need(len(ids) == len(set(ids)) == N_FREELANCERS + N_CLIENTS, "user ids unique")
    need(len({u["email"] for u in R["auth_users"]}) == len(ids), "emails unique")
    need(len({p["full_name"] for p in R["profiles"]}) == len(ids), "names unique")
    users = set(ids)
    fl_ids = set(ds.fl_meta)

    for table in ("tickets", "proposals", "servers", "brief_versions", "milestones", "reviews", "past_projects"):
        keys = [r["id"] for r in R[table]]
        need(len(keys) == len(set(keys)), f"{table} ids unique")

    tickets = {t["id"]: t for t in R["tickets"]}
    for t in tickets.values():
        need(t["owner_id"] in ds.client_ids, "ticket client")
        if t["budget_min"] is not None:
            need(t["budget_min"] <= t["budget_max"], "ticket budget band")
        need(t["status"] in ("draft", "open", "assigned", "completed", "cancelled"), "ticket status")
        if t["status"] == "open":
            need(t["embedding"] is not None or not ds.with_embeddings, "open ticket embedding")

    pairs = set()
    accepted: Dict[str, str] = {}
    for p in R["proposals"]:
        need(p["ticket_id"] in tickets and p["freelancer_id"] in fl_ids, "proposal fk")
        key = (p["ticket_id"], p["freelancer_id"])
        need(key not in pairs, "proposal unique (ticket, freelancer)")
        pairs.add(key)
        need(p["price"] > 0 and p["timeline_days"] > 0, "proposal positive")
        if p["status"] == "accepted":
            need(p["ticket_id"] not in accepted, "one accepted proposal per ticket")
            accepted[p["ticket_id"]] = p["freelancer_id"]

    servers = {s["id"]: s for s in R["servers"]}
    need(len({s["ticket_id"] for s in R["servers"]}) == len(servers), "server.ticket_id unique")
    for s in servers.values():
        t = tickets[s["ticket_id"]]
        need(s["ticket_id"] in accepted, "server needs accepted proposal")
        need(s["owner_id"] == t["owner_id"], "server owner is ticket client")
        need((s["status"], t["status"]) in {("completed", "completed"), ("active", "assigned")}, "server/ticket status pair")
    for t in tickets.values():
        if t["status"] in ("assigned", "completed"):
            need(any(s["ticket_id"] == t["id"] for s in R["servers"]), "assigned/completed ticket has server")

    # reviews
    seen = set()
    for r in R["reviews"]:
        s = servers[r["server_id"]]
        need(s["status"] == "completed", "reviews only on completed servers")
        members = {s["owner_id"], accepted[s["ticket_id"]]}
        need(r["reviewer_id"] in members and r["reviewee_id"] in members and r["reviewer_id"] != r["reviewee_id"],
             "review parties are the two members")
        need(1 <= r["rating"] <= 5, "rating range")
        key = (r["server_id"], r["reviewer_id"])
        need(key not in seen, "review unique (server, reviewer)")
        seen.add(key)
        need(r["reviewer_id"] in users and r["reviewee_id"] in users, "review fk")

    # milestones
    ms = {m["id"]: m for m in R["milestones"]}
    for m in ms.values():
        need(m["server_id"] in servers, "milestone fk")

    for f in R["freelancer_profiles"]:
        need(f["min_project_budget"] <= f["max_project_budget"], "budget band")

    # ----------------------------------------------------- edge-case encoding
    st = review_stats(ds)
    F = ds.edge_cases["freelancers"]
    n5, s5 = st.get(F["bayes_single_perfect"], (0, 0))
    need((n5, s5) == (1, 5), "bayesian trap: exactly one 5-star review")
    n40, s40 = st[F["bayes_forty_solid"]]
    need(n40 == 40 and s40 == 192, "bayesian trap: forty reviews, mean exactly 4.8")
    for k in ("new_1", "new_2", "new_3", "new_4", "new_5", "new_6"):
        need(F[k] not in st, f"{k} has zero reviews")
        need(all(s in ds.fl_meta[F[k]]["skills"] for s in T2_SKILLS), f"{k} full skill match")
    need(st[F["flutter_43"]] == (20, 86), "relevance: Flutter dev mean exactly 4.3")
    need(st[F["wordpress_49"]] == (20, 98), "relevance: WordPress dev mean exactly 4.9")
    need(st[F["inactive_strong"]] == (30, 144) and ds.fl_meta[F["inactive_strong"]]["active_days"] == 180,
         "inactive strong profile")
    for k in ("unavailable_1", "unavailable_2"):
        need(ds.fl_meta[F[k]]["available"] is False, f"{k} unavailable")
    for k, floor in (("overpriced_1", 80000), ("overpriced_2", 95000)):
        need(ds.fl_meta[F[k]]["rate"][0] >= floor, f"{k} rate far above budget")


# =========================================================================== #
# SQL rendering
# =========================================================================== #
def render_sql(ds: Dataset) -> str:
    R = ds.rows
    F = ds.edge_cases["freelancers"]
    T = ds.edge_cases["tickets"]
    st = review_stats(ds)

    def who(key: str) -> str:
        fid = F[key]
        n, s = st.get(fid, (0, 0))
        mean = f"{s / n:.2f}" if n else "n/a"
        m = ds.fl_meta[fid]
        return f"--   {key:<22} {fid}  {m['name']} ({m['track']}, reviews={n}, mean={mean}, active {m['active_days']}d ago)"

    header = [
        "-- =============================================================================",
        "-- seed.sql  -  GENERATED by scripts/generate_mock_data.py (random.seed(42)). DO NOT EDIT BY HAND.",
        "-- DEVELOPMENT / TEST DATA ONLY. Never run against a production database.",
        "--",
        f"-- {N_FREELANCERS} freelancers, {N_CLIENTS} clients, {len(R['past_projects'])} past_projects, "
        f"{len(R['tickets'])} tickets, {len(R['proposals'])} proposals, {len(R['servers'])} servers,",
        f"-- {len(R['reviews'])} reviews, {len(R['milestones'])} milestones.",
        "-- Seeded auth users have NO password (non-loginable); impersonate them via JWT claims in tests.",
        "-- Timestamps are relative to now(), so ages stay correct whenever you seed.",
        "-- Embeddings are SYNTHETIC (hash-seeded, skill-overlap-aware) - replace with real ones.",
        "--",
        "-- RANKING EDGE CASES (query ticket -> personas)",
        f"--  1. bayesian_trap          ticket {T['bayesian_trap']}  (React/Node/Express/MongoDB/JWT Auth, 25k-40k)",
        who("bayes_single_perfect"), who("bayes_forty_solid"),
        f"--  2. new_freelancer         ticket {T['new_freelancer']}  (Flutter/Dart/Firebase/UPI Integration, 35k-60k)",
        *[who(f"new_{i}") for i in range(1, 7)],
        f"--  3. filtered_out           ticket {T['filtered_out']}  (Shopify/Liquid/Theme Customization/Payment Gateways, 15k-30k)",
        who("unavailable_1"), who("unavailable_2"), who("overpriced_1"), who("overpriced_2"), who("filter_control"),
        f"--  4. relevance_beats_rating ticket {T['relevance_beats_rating']}  (Flutter/Dart/Firebase/Google Maps API, 30k-55k)",
        who("flutter_43"), who("wordpress_49"),
        f"--  5. inactive_penalty       ticket {T['inactive_penalty']}  (Python/Django/DRF/PostgreSQL, 40k-70k)",
        who("inactive_strong"), who("active_peer"),
        "-- =============================================================================",
        "",
        "begin;",
        "",
    ]

    parts: List[str] = ["\n".join(header)]

    parts.append("-- 1. auth.users (the on_auth_user_created trigger creates profiles; step 2 upserts them)\n")
    parts.append(insert_stmt("auth.users", TABLE_COLUMNS["auth_users"], R["auth_users"], chunk=60))

    parts.append("-- 2. profiles\n")
    parts.append(insert_stmt(
        "public.profiles", TABLE_COLUMNS["profiles"], R["profiles"], chunk=60,
        conflict=("on conflict (id) do update set role = excluded.role, full_name = excluded.full_name, "
                  "avatar_url = excluded.avatar_url, is_guest = excluded.is_guest, created_at = excluded.created_at")))

    parts.append("-- 3. freelancer_profiles\n")
    parts.append(insert_stmt("public.freelancer_profiles", TABLE_COLUMNS["freelancer_profiles"],
                             R["freelancer_profiles"], chunk=25))
    parts.append("-- 4. past_projects\n")
    parts.append(insert_stmt("public.past_projects", TABLE_COLUMNS["past_projects"], R["past_projects"]))
    parts.append("-- 5. tickets\n")
    parts.append(insert_stmt("public.tickets", TABLE_COLUMNS["tickets"], R["tickets"], chunk=50))
    parts.append("-- 6. proposals\n")
    parts.append(insert_stmt("public.proposals", TABLE_COLUMNS["proposals"], R["proposals"]))
    parts.append("-- 7. servers and brief_versions\n")
    parts.append(insert_stmt("public.servers", TABLE_COLUMNS["servers"], R["servers"]))
    parts.append(insert_stmt("public.brief_versions", TABLE_COLUMNS["brief_versions"], R["brief_versions"]))

    parts.append("""-- 8. Default channels, memberships and the pinned verified-brief message for every seeded server.
insert into public.channels (id, server_id, name, kind, position, created_at)
select md5(s.id::text || ':' || c.name)::uuid, s.id, c.name, c.kind, c.pos, s.created_at
  from public.servers s
 cross join (values ('general', 'general', 0), ('requirements', 'requirements', 1), ('deliverables', 'deliverables', 2)) as c(name, kind, pos)
on conflict do nothing;

insert into public.memberships (server_id, user_id, role)
select s.id, s.owner_id, 'owner' from public.servers s
union all
select s.id, s.freelancer_id, 'freelancer' from public.servers s
on conflict do nothing;

insert into public.messages (id, channel_id, server_id, author_id, kind, content, metadata, pinned, created_at)
select md5('brief:' || c.id::text)::uuid, c.id, s.id, null, 'brief',
       'Verified project brief (v1)',
       jsonb_build_object('brief', t.brief, 'version', 1),
       true,
       c.created_at + interval '1 second'
  from public.channels c
  join public.servers s on s.id = c.server_id
  join public.tickets t on t.id = s.ticket_id
 where c.name = 'requirements'
on conflict do nothing;
""")

    parts.append("-- 9. milestones\n")
    parts.append(insert_stmt("public.milestones", TABLE_COLUMNS["milestones"], R["milestones"]))
    parts.append("-- 10. reviews (the reviews_sync_stats trigger also updates freelancer_stats; step 11 makes it explicit)\n")
    parts.append(insert_stmt("public.reviews", TABLE_COLUMNS["reviews"], R["reviews"]))

    parts.append("""-- 11. freelancer_stats: recomputed from source tables so the seed is correct regardless of trigger order.
insert into public.freelancer_stats (user_id, review_count, rating_sum, accepted_count, completed_count)
select fp.user_id,
       (select count(*)                from public.reviews  r where r.reviewee_id = fp.user_id),
       (select coalesce(sum(r.rating), 0) from public.reviews r where r.reviewee_id = fp.user_id),
       (select count(*)                from public.proposals p
         where p.freelancer_id = fp.user_id and p.status = 'accepted'),
       (select count(*)                from public.proposals p
          join public.servers s on s.ticket_id = p.ticket_id
         where p.freelancer_id = fp.user_id and p.status = 'accepted' and s.status = 'completed')
  from public.freelancer_profiles fp
on conflict (user_id) do update
   set review_count    = excluded.review_count,
       rating_sum      = excluded.rating_sum,
       accepted_count  = excluded.accepted_count,
       completed_count = excluded.completed_count;

commit;
""")
    return "\n".join(p for p in parts if p)


# =========================================================================== #
# CLI
# =========================================================================== #
def main(argv: Optional[Sequence[str]] = None) -> int:
    default_out = Path(__file__).resolve().parent.parent / "supabase" / "seed.sql"
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, default=default_out)
    ap.add_argument("--no-embeddings", action="store_true", help="omit synthetic 768-d embeddings")
    ap.add_argument("--check", action="store_true", help="do not write; exit 1 if --out differs from generated SQL")
    args = ap.parse_args(argv)

    ds = build_dataset(with_embeddings=not args.no_embeddings)
    validate_dataset(ds)
    sql = render_sql(ds)

    if args.check:
        current = args.out.read_text(encoding="utf-8") if args.out.exists() else None
        if current != sql:
            print(f"STALE: {args.out} does not match generator output", file=sys.stderr)
            return 1
        print(f"OK: {args.out} is up to date")
        return 0

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(sql, encoding="utf-8")
    R = ds.rows
    print(f"wrote {args.out} ({len(sql) / 1e6:.2f} MB): "
          f"{len(ds.fl_meta)} freelancers, {len(ds.client_ids)} clients, {len(R['past_projects'])} past_projects, "
          f"{len(R['tickets'])} tickets, {len(R['servers'])} servers, {len(R['reviews'])} reviews, "
          f"{len(R['milestones'])} milestones")
    return 0


if __name__ == "__main__":
    sys.exit(main())
