import { Injectable, Logger } from '@nestjs/common';
import axios, { AxiosInstance } from 'axios';

/**
 * @deprecated FleetDM integration is being replaced by the custom Comp AI Device Agent.
 * See packages/device-agent for the new implementation.
 * Device data is now stored in the Device database model.
 * This service will be removed in a future release.
 */
@Injectable()
export class FleetService {
  private readonly logger = new Logger(FleetService.name);
  private fleetInstance: AxiosInstance;

  constructor() {
    this.fleetInstance = axios.create({
      baseURL: `${process.env.FLEET_URL}/api/v1/fleet`,
      headers: {
        Authorization: `Bearer ${process.env.FLEET_TOKEN}`,
        'Content-Type': 'application/json',
      },
      timeout: 30000, // 30 second timeout
    });

    // Add request/response interceptors for logging
    this.fleetInstance.interceptors.request.use(
      (config) => {
        this.logger.debug(
          `FleetDM Request: ${config.method?.toUpperCase()} ${config.url}`,
        );
        return config;
      },
      (error) => {
        this.logger.error('FleetDM Request Error:', error);
        return Promise.reject(error);
      },
    );

    this.fleetInstance.interceptors.response.use(
      (response) => {
        this.logger.debug(
          `FleetDM Response: ${response.status} ${response.config.url}`,
        );
        return response;
      },
      (error) => {
        this.logger.error(
          `FleetDM Response Error: ${error.response?.status} ${error.config?.url}`,
          error.response?.data,
        );
        return Promise.reject(error);
      },
    );
  }

  /**
   * List the hosts under a label, but only when that label belongs to `ownerId`.
   * Label ids are shared by every tenant on this FleetDM instance, so a stored
   * id alone does not prove ownership. Our labels are named after the member or
   * organization they were created for; any other label yields no hosts.
   */
  async getHostsByLabel({
    labelId,
    ownerId,
  }: {
    labelId: number;
    ownerId: string;
  }) {
    try {
      const label = await this.findLabel(labelId);
      if (!label) {
        this.logger.warn(`FleetDM label ${labelId} does not exist; ignoring it`);
        return { hosts: [] };
      }
      if (label.name !== ownerId) {
        this.logger.warn(
          `FleetDM label ${labelId} does not belong to ${ownerId}; ignoring it`,
        );
        return { hosts: [] };
      }
      const response = await this.fleetInstance.get(`/labels/${labelId}/hosts`);
      return response.data;
    } catch (error) {
      this.logger.error(`Failed to get hosts for label ${labelId}:`, error);
      throw new Error(`Failed to fetch hosts for label ${labelId}`);
    }
  }

  /**
   * FleetDM answers 404 for a label id it does not have, so a stale stored id
   * resolves to null instead of an error: a missing label owns no hosts.
   */
  private async findLabel(labelId: number): Promise<{ name?: string } | null> {
    try {
      const response = await this.fleetInstance.get(`/labels/${labelId}`);
      return response.data?.label ?? {};
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async getHostById(hostId: number) {
    try {
      const response = await this.fleetInstance.get(`/hosts/${hostId}`);
      return response.data;
    } catch (error) {
      this.logger.error(`Failed to get host ${hostId}:`, error);
      throw new Error(`Failed to fetch host ${hostId}`);
    }
  }

  /**
   * Remove a single host from FleetDM by ID
   * @param hostId - The FleetDM host ID
   */
  async removeHostById(hostId: number): Promise<void> {
    try {
      await this.fleetInstance.delete(`/hosts/${hostId}`);
      this.logger.debug(`Deleted host ${hostId} from FleetDM`);
    } catch (error) {
      this.logger.error(`Failed to delete host ${hostId}:`, error);
      throw new Error(`Failed to remove host ${hostId}`);
    }
  }

  async getMultipleHosts(hostIds: number[]) {
    try {
      const requests = hostIds.map((id) => this.getHostById(id));
      const responses = await Promise.all(requests);
      return responses.map((response) => response.host);
    } catch (error) {
      this.logger.error('Failed to get multiple hosts:', error);
      throw new Error('Failed to fetch multiple hosts');
    }
  }

  /**
   * Remove all hosts from FleetDM that belong to a specific label
   * @param fleetDmLabelId - The FleetDM label ID
   * @param ownerId - The member or organization the label must belong to
   * @returns Promise with deletion results
   */
  async removeHostsByLabel({
    fleetDmLabelId,
    ownerId,
  }: {
    fleetDmLabelId: number;
    ownerId: string;
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    hostIds: number[];
  }> {
    try {
      // Get all hosts for this label
      const labelHosts = await this.getHostsByLabel({
        labelId: fleetDmLabelId,
        ownerId,
      });

      if (!labelHosts.hosts || labelHosts.hosts.length === 0) {
        this.logger.log(`No hosts found for label ${fleetDmLabelId}`);
        return {
          deletedCount: 0,
          failedCount: 0,
          hostIds: [],
        };
      }

      // Extract host IDs
      const hostIds = labelHosts.hosts.map((host: { id: number }) => host.id);

      // Delete each host using removeHostById for consistent behavior
      const deletePromises = hostIds.map(async (hostId: number) => {
        try {
          await this.removeHostById(hostId);
          return { success: true, hostId };
        } catch {
          return { success: false, hostId };
        }
      });

      const results = await Promise.all(deletePromises);
      const deletedCount = results.filter((r) => r.success).length;
      const failedCount = results.filter((r) => !r.success).length;

      this.logger.log(
        `Removed hosts from FleetDM for label ${fleetDmLabelId}: ${deletedCount} deleted, ${failedCount} failed`,
      );

      return {
        deletedCount,
        failedCount,
        hostIds,
      };
    } catch (error) {
      this.logger.error(
        `Failed to remove hosts for label ${fleetDmLabelId}:`,
        error,
      );
      throw new Error(
        `Failed to remove hosts for label ${fleetDmLabelId}: ${error.message}`,
      );
    }
  }
}
