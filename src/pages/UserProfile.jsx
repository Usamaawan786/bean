import { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { motion } from "framer-motion";
import { ArrowLeft, User, Loader2, MessageSquare } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import PostCard from "@/components/community/PostCard";
import UserBadge from "@/components/community/UserBadge";
import BeanVerifiedBadge from "@/components/community/BeanVerifiedBadge";

export default function UserProfile() {
  const params = new URLSearchParams(window.location.search);
  // Profiles are addressed by the member's non-email id.
  const targetUserId = params.get("u");
  // Legacy links (older notifications) may still carry an email; it is resolved
  // on the server and never echoed back to the page.
  const legacyEmail = params.get("email");
  const navigate = useNavigate();

  const [currentUser, setCurrentUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [followLoading, setFollowLoading] = useState(false);
  const [isLoadingUser, setIsLoadingUser] = useState(true);

  useEffect(() => {
    loadProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetUserId, legacyEmail]);

  const loadProfile = async () => {
    setIsLoadingUser(true);
    try {
      const me = await base44.auth.isAuthenticated()
        .then(ok => (ok ? base44.auth.me() : null))
        .catch(() => null);
      setCurrentUser(me);
      const res = await base44.functions.invoke("getCommunityData", {
        action: "profile",
        userId: targetUserId || undefined,
        email: targetUserId ? undefined : (legacyEmail || undefined),
      });
      setProfile(res?.data?.profile || null);
    } catch (e) {
      console.error(e);
      setProfile(null);
    }
    setIsLoadingUser(false);
  };

  const handleFollow = async () => {
    if (!currentUser) {
      base44.auth.redirectToLogin(window.location.pathname + window.location.search);
      return;
    }
    if (!profile?.user_id) return;
    setFollowLoading(true);
    try {
      const action = profile.is_following ? "unfollow" : "follow";
      await base44.functions.invoke("followUser", { targetUserId: profile.user_id, action });
      toast.success(profile.is_following ? "Unfollowed" : "Following!");
      await loadProfile();
    } catch (e) {
      toast.error("Something went wrong");
    }
    setFollowLoading(false);
  };

  const handleLike = async (post) => {
    if (!currentUser) return;
    await base44.functions.invoke("likePost", { postId: post.id });
    await loadProfile();
  };

  const approvedPosts = profile?.posts || [];
  const badges = profile?.badges || [];

  if (isLoadingUser) {
    return <div className="min-h-screen bg-[#F5F1ED] flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#8B7355]" /></div>;
  }

  if (!profile) {
    return (
      <div className="min-h-screen bg-[#F5F1ED] flex flex-col items-center justify-center px-6 text-center">
        <User className="h-10 w-10 text-[#C9B8A6] mb-3" />
        <p className="text-[#5C4A3A] font-semibold">Profile not found</p>
        <Link to={createPageUrl("Community")} className="text-sm text-[#8B7355] mt-3 underline">Back to Community</Link>
      </div>
    );
  }

  return (
    <div className="h-screen overflow-y-auto bg-[#F5F1ED]">
      <div className="bg-gradient-to-br from-[#8B7355] to-[#6B5744] text-white">
        <div className="max-w-lg mx-auto px-5 pt-6 pb-20">
          <Link to={createPageUrl("Community")} className="inline-flex items-center gap-1 text-[#E8DED8] text-sm mb-6 hover:text-white transition-colors">
            <ArrowLeft className="h-4 w-4" /> Back
          </Link>
          <h1 className="text-xl font-bold">Profile</h1>
        </div>
      </div>

      <div className="relative z-10 flex justify-center -mt-16">
        <div className="w-28 h-28 rounded-full bg-white p-2 shadow-lg">
          {profile.profile_picture ? (
            <img src={profile.profile_picture} alt="Profile" className="w-full h-full rounded-full object-cover" />
          ) : (
            <div className="w-full h-full rounded-full bg-gradient-to-br from-[#D4C4B0] to-[#C9B8A6] flex items-center justify-center">
              <User className="h-10 w-10 text-white" />
            </div>
          )}
        </div>
      </div>

      <div className="max-w-lg mx-auto px-5 pt-4 pb-24">
        <div className="text-center mb-4">
          <div className="flex items-center justify-center gap-2">
            <h2 className="text-xl font-bold text-[#5C4A3A]">{profile.display_name}</h2>
            {profile.is_bean_official && <BeanVerifiedBadge size="md" />}
          </div>
          {!profile.is_bean_official && badges.length > 0 && (
            <div className="flex items-center justify-center gap-2 mt-2 flex-wrap">
              {badges.map(badgeKey => (
                <UserBadge key={badgeKey} badgeKey={badgeKey} size="sm" />
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-3 mb-5">
          <div className="bg-white rounded-2xl border border-[#E8DED8] p-4 text-center">
            <div className="text-2xl font-bold text-[#8B7355]">{approvedPosts.length}</div>
            <div className="text-xs text-[#C9B8A6] mt-1">Posts</div>
          </div>
          <div className="bg-white rounded-2xl border border-[#E8DED8] p-4 text-center">
            <div className="text-2xl font-bold text-[#8B7355]">{profile.follower_count}</div>
            <div className="text-xs text-[#C9B8A6] mt-1">Followers</div>
          </div>
          <div className="bg-white rounded-2xl border border-[#E8DED8] p-4 text-center">
            <div className="text-2xl font-bold text-[#8B7355]">{profile.following_count}</div>
            <div className="text-xs text-[#C9B8A6] mt-1">Following</div>
          </div>
        </div>

        <div className="flex gap-3 mb-6">
          {currentUser && !profile.is_me && (
            <Button
              onClick={handleFollow}
              disabled={followLoading}
              className={`flex-1 rounded-2xl h-12 text-base font-semibold ${
                profile.is_following
                  ? "bg-white text-[#8B7355] border-2 border-[#8B7355] hover:bg-[#F5EBE8]"
                  : "bg-gradient-to-r from-[#8B7355] to-[#6B5744] text-white hover:from-[#6B5744] hover:to-[#5C4A3A]"
              }`}
            >
              {followLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : profile.is_following ? "Following ✓" : "Follow"}
            </Button>
          )}
          {currentUser?.role === "admin" && profile.admin_email && (
            <Button
              onClick={() => navigate(`/AdminChat?user=${encodeURIComponent(profile.admin_email)}`)}
              className="rounded-2xl h-12 px-5 gap-2 bg-[#0084FF] hover:bg-blue-600 text-white font-semibold"
            >
              <MessageSquare className="h-4 w-4" />
              Message User
            </Button>
          )}
        </div>

        <h3 className="font-bold text-[#5C4A3A] mb-4">Posts ({approvedPosts.length})</h3>

        {approvedPosts.length === 0 ? (
          <div className="text-center py-12 text-[#C9B8A6]">No posts yet</div>
        ) : (
          <div className="space-y-4">
            {approvedPosts.map(post => (
              <motion.div key={post.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
                <PostCard
                  post={post}
                  currentUserEmail={currentUser?.email}
                  currentUser={currentUser}
                  currentUserFollowing={currentUser?.following || []}
                  currentUserSavedPosts={currentUser?.saved_posts || []}
                  onLike={handleLike}
                  onReport={() => {}}
                  onReaction={() => {}}
                  onBlock={() => {}}
                  onFollow={() => {}}
                  onSave={() => {}}
                />
              </motion.div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}